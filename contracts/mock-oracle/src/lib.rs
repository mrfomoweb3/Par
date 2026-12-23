//! SEP-40 compliant price oracle for **testnet only**.
//!
//! Four instances are deployed and labelled "Pyth (mock)", "RedStone (mock)",
//! "Chainlink (mock)" and "Reflector (mock)". An admin (the seeder and the
//! chaos script) pushes prices with `set_price`. Nothing here is a real feed.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Address,
    Env, String, Symbol, Vec,
};

/// SEP-40 asset identifier.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

/// SEP-40 price record.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum OracleError {
    InvalidPrice = 1,
    UnknownAsset = 2,
    NotInitialized = 3,
}

#[contracttype]
enum Key {
    Admin,
    Name,
    Decimals,
    Resolution,
    Base,
    Assets,
    History(Asset),
}

#[contractevent]
#[derive(Clone, Debug)]
pub struct PriceSet {
    #[topic]
    pub asset: Asset,
    pub price: i128,
    pub timestamp: u64,
}

/// Number of historical records kept per asset.
const HISTORY: u32 = 32;
const DAY_IN_LEDGERS: u32 = 17_280;
const BUMP: u32 = 30 * DAY_IN_LEDGERS;
const THRESHOLD: u32 = BUMP - DAY_IN_LEDGERS;

#[contract]
pub struct MockOracle;

fn bump(e: &Env) {
    e.storage().instance().extend_ttl(THRESHOLD, BUMP);
}

fn history(e: &Env, asset: &Asset) -> Vec<PriceData> {
    let key = Key::History(asset.clone());
    match e.storage().persistent().get::<_, Vec<PriceData>>(&key) {
        Some(h) => {
            e.storage().persistent().extend_ttl(&key, THRESHOLD, BUMP);
            h
        }
        None => Vec::new(e),
    }
}

#[contractimpl]
impl MockOracle {
    pub fn __constructor(
        e: &Env,
        admin: Address,
        name: String,
        decimals: u32,
        resolution: u32,
        base: Asset,
    ) {
        let s = e.storage().instance();
        s.set(&Key::Admin, &admin);
        s.set(&Key::Name, &name);
        s.set(&Key::Decimals, &decimals);
        s.set(&Key::Resolution, &resolution);
        s.set(&Key::Base, &base);
        s.set(&Key::Assets, &Vec::<Asset>::new(e));
    }

    /// Admin only. Records `price` for `asset` at the current ledger time.
    pub fn set_price(e: &Env, asset: Asset, price: i128) {
        let admin: Address = e.storage().instance().get(&Key::Admin).unwrap_or_else(|| {
            panic_with_error!(e, OracleError::NotInitialized);
        });
        admin.require_auth();
        if price <= 0 {
            panic_with_error!(e, OracleError::InvalidPrice);
        }
        bump(e);

        let mut assets: Vec<Asset> = e
            .storage()
            .instance()
            .get(&Key::Assets)
            .unwrap_or(Vec::new(e));
        if !assets.contains(&asset) {
            assets.push_back(asset.clone());
            e.storage().instance().set(&Key::Assets, &assets);
        }

        let timestamp = e.ledger().timestamp();
        let mut h = history(e, &asset);
        // Same-timestamp updates replace the newest record.
        if let Some(last) = h.last() {
            if last.timestamp == timestamp {
                h.pop_back();
            }
        }
        h.push_back(PriceData { price, timestamp });
        while h.len() > HISTORY {
            h.pop_front();
        }
        let key = Key::History(asset.clone());
        e.storage().persistent().set(&key, &h);
        e.storage().persistent().extend_ttl(&key, THRESHOLD, BUMP);

        PriceSet {
            asset,
            price,
            timestamp,
        }
        .publish(e);
    }

    /// Admin only. Moves admin rights to `new_admin`.
    pub fn set_admin(e: &Env, new_admin: Address) {
        let admin: Address = e.storage().instance().get(&Key::Admin).unwrap_or_else(|| {
            panic_with_error!(e, OracleError::NotInitialized);
        });
        admin.require_auth();
        e.storage().instance().set(&Key::Admin, &new_admin);
    }

    /// Display label, e.g. "Pyth (mock)".
    pub fn name(e: &Env) -> String {
        e.storage()
            .instance()
            .get(&Key::Name)
            .unwrap_or(String::from_str(e, ""))
    }

    // ---------------- SEP-40 ----------------

    pub fn base(e: &Env) -> Asset {
        e.storage()
            .instance()
            .get(&Key::Base)
            .unwrap_or(Asset::Other(Symbol::new(e, "USD")))
    }

    pub fn assets(e: &Env) -> Vec<Asset> {
        e.storage()
            .instance()
            .get(&Key::Assets)
            .unwrap_or(Vec::new(e))
    }

    pub fn decimals(e: &Env) -> u32 {
        e.storage().instance().get(&Key::Decimals).unwrap_or(7)
    }

    pub fn resolution(e: &Env) -> u32 {
        e.storage().instance().get(&Key::Resolution).unwrap_or(300)
    }

    /// Most recent price at or before `timestamp`.
    pub fn price(e: &Env, asset: Asset, timestamp: u64) -> Option<PriceData> {
        let h = history(e, &asset);
        let mut i = h.len();
        while i > 0 {
            i -= 1;
            if let Some(p) = h.get(i) {
                if p.timestamp <= timestamp {
                    return Some(p);
                }
            }
        }
        None
    }

    /// Up to `records` most recent prices, newest first.
    pub fn prices(e: &Env, asset: Asset, records: u32) -> Option<Vec<PriceData>> {
        let h = history(e, &asset);
        if h.is_empty() {
            return None;
        }
        let mut out = Vec::new(e);
        let mut i = h.len();
        while i > 0 && out.len() < records {
            i -= 1;
            if let Some(p) = h.get(i) {
                out.push_back(p);
            }
        }
        Some(out)
    }

    pub fn lastprice(e: &Env, asset: Asset) -> Option<PriceData> {
        history(e, &asset).last()
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::{Address as _, Ledger};

    fn setup() -> (Env, MockOracleClient<'static>, Address) {
        let e = Env::default();
        e.mock_all_auths();
        let admin = Address::generate(&e);
        let id = e.register(
            MockOracle,
            (
                admin.clone(),
                String::from_str(&e, "Pyth (mock)"),
                7u32,
                300u32,
                Asset::Other(Symbol::new(&e, "USD")),
            ),
        );
        (e.clone(), MockOracleClient::new(&e, &id), admin)
    }

    #[test]
    fn sep40_roundtrip() {
        let (e, o, _) = setup();
        let token = Address::generate(&e);
        let a = Asset::Stellar(token);
        assert_eq!(o.lastprice(&a), None);
        e.ledger().set_timestamp(1_000);
        o.set_price(&a, &10_000_000);
        e.ledger().set_timestamp(1_300);
        o.set_price(&a, &9_900_000);
        assert_eq!(o.lastprice(&a).map(|p| p.price), Some(9_900_000));
        assert_eq!(o.price(&a, &1_100).map(|p| p.price), Some(10_000_000));
        assert_eq!(o.prices(&a, &5).map(|v| v.len()), Some(2));
        assert_eq!(o.decimals(), 7);
        assert_eq!(o.resolution(), 300);
        assert_eq!(o.assets().len(), 1);
        assert_eq!(o.name(), String::from_str(&e, "Pyth (mock)"));
    }

    #[test]
    fn rejects_non_positive_price() {
        let (e, o, _) = setup();
        let a = Asset::Stellar(Address::generate(&e));
        assert!(o.try_set_price(&a, &0).is_err());
    }

    #[test]
    fn history_is_bounded() {
        let (e, o, _) = setup();
        let a = Asset::Stellar(Address::generate(&e));
        for i in 0..40u64 {
            e.ledger().set_timestamp(1_000 + i * 10);
            o.set_price(&a, &(10_000_000 + i as i128));
        }
        assert_eq!(o.prices(&a, &100).map(|v| v.len()), Some(HISTORY));
    }
}
