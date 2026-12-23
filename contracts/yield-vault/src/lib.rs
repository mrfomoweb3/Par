//! **Testnet mock** yield vault (fallback for Blend, see README).
//!
//! ERC-4626-like, multi-asset. Each reserve's share price grows at an
//! admin-set APR. An admin can raise `utilization` to simulate a bank run:
//! withdrawals beyond the free liquidity then fail, as they would in a real
//! lending pool that has lent everything out.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error,
    token::TokenClient, Address, Env,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum VaultError {
    NotInitialized = 1,
    UnknownReserve = 2,
    InvalidAmount = 3,
    InsufficientShares = 4,
    InsufficientLiquidity = 5,
    InvalidParams = 6,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Reserve {
    pub apr_bps: u32,
    pub utilization_bps: u32,
    /// Share price, 7-decimal fixed point (starts at 1.0000000).
    pub index: i128,
    pub last_update: u64,
    pub total_shares: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReserveInfo {
    pub asset: Address,
    pub apr_bps: u32,
    pub utilization_bps: u32,
    pub index: i128,
    pub total_shares: i128,
    pub total_underlying: i128,
    pub available: i128,
}

#[contracttype]
enum Key {
    Admin,
    Reserve(Address),
    Shares(Address, Address),
}

#[contractevent]
#[derive(Clone, Debug)]
pub struct Deposit {
    #[topic]
    pub from: Address,
    #[topic]
    pub asset: Address,
    pub amount: i128,
    pub shares: i128,
}

#[contractevent]
#[derive(Clone, Debug)]
pub struct Withdraw {
    #[topic]
    pub from: Address,
    #[topic]
    pub asset: Address,
    pub amount: i128,
    pub shares: i128,
    pub to: Address,
}

const ONE: i128 = 10_000_000;
const BPS: i128 = 10_000;
const YEAR: i128 = 31_536_000;
const DAY_IN_LEDGERS: u32 = 17_280;
const BUMP: u32 = 30 * DAY_IN_LEDGERS;
const THRESHOLD: u32 = BUMP - DAY_IN_LEDGERS;

#[contract]
pub struct YieldVault;

fn admin(e: &Env) -> Address {
    e.storage()
        .instance()
        .get(&Key::Admin)
        .unwrap_or_else(|| panic_with_error!(e, VaultError::NotInitialized))
}

fn load(e: &Env, asset: &Address) -> Reserve {
    let k = Key::Reserve(asset.clone());
    let r: Reserve = e
        .storage()
        .persistent()
        .get(&k)
        .unwrap_or_else(|| panic_with_error!(e, VaultError::UnknownReserve));
    e.storage().persistent().extend_ttl(&k, THRESHOLD, BUMP);
    accrue(e, r)
}

fn accrue(e: &Env, mut r: Reserve) -> Reserve {
    let now = e.ledger().timestamp();
    if now > r.last_update {
        let dt = (now - r.last_update) as i128;
        let growth = r.index * (r.apr_bps as i128) * dt / (BPS * YEAR);
        r.index += growth;
        r.last_update = now;
    }
    r
}

fn save(e: &Env, asset: &Address, r: &Reserve) {
    let k = Key::Reserve(asset.clone());
    e.storage().persistent().set(&k, r);
    e.storage().persistent().extend_ttl(&k, THRESHOLD, BUMP);
}

fn shares_of(e: &Env, who: &Address, asset: &Address) -> i128 {
    e.storage()
        .persistent()
        .get(&Key::Shares(who.clone(), asset.clone()))
        .unwrap_or(0)
}

fn set_shares(e: &Env, who: &Address, asset: &Address, v: i128) {
    let k = Key::Shares(who.clone(), asset.clone());
    if v == 0 {
        e.storage().persistent().remove(&k);
    } else {
        e.storage().persistent().set(&k, &v);
        e.storage().persistent().extend_ttl(&k, THRESHOLD, BUMP);
    }
}

fn underlying(r: &Reserve) -> i128 {
    r.total_shares * r.index / ONE
}

fn available(r: &Reserve) -> i128 {
    underlying(r) * (BPS - r.utilization_bps as i128) / BPS
}

#[contractimpl]
impl YieldVault {
    pub fn __constructor(e: &Env, admin: Address) {
        e.storage().instance().set(&Key::Admin, &admin);
    }

    /// Admin: open a reserve for `asset` at `apr_bps`.
    pub fn add_reserve(e: &Env, asset: Address, apr_bps: u32) {
        admin(e).require_auth();
        if apr_bps > 10_000 {
            panic_with_error!(e, VaultError::InvalidParams);
        }
        e.storage().instance().extend_ttl(THRESHOLD, BUMP);
        let r = Reserve {
            apr_bps,
            utilization_bps: 0,
            index: ONE,
            last_update: e.ledger().timestamp(),
            total_shares: 0,
        };
        save(e, &asset, &r);
    }

    /// Admin: change the APR.
    pub fn set_apr(e: &Env, asset: Address, apr_bps: u32) {
        admin(e).require_auth();
        let mut r = load(e, &asset);
        r.apr_bps = apr_bps;
        save(e, &asset, &r);
    }

    /// Admin: set utilization (0..=10000 bps). 9900 simulates a bank run.
    pub fn set_utilization(e: &Env, asset: Address, utilization_bps: u32) {
        admin(e).require_auth();
        if utilization_bps > 10_000 {
            panic_with_error!(e, VaultError::InvalidParams);
        }
        let mut r = load(e, &asset);
        r.utilization_bps = utilization_bps;
        save(e, &asset, &r);
    }

    pub fn deposit(e: &Env, from: Address, asset: Address, amount: i128) -> i128 {
        from.require_auth();
        if amount <= 0 {
            panic_with_error!(e, VaultError::InvalidAmount);
        }
        let mut r = load(e, &asset);
        let shares = amount * ONE / r.index;
        if shares <= 0 {
            panic_with_error!(e, VaultError::InvalidAmount);
        }
        TokenClient::new(e, &asset).transfer(&from, e.current_contract_address(), &amount);
        r.total_shares += shares;
        save(e, &asset, &r);
        set_shares(e, &from, &asset, shares_of(e, &from, &asset) + shares);
        Deposit {
            from,
            asset,
            amount,
            shares,
        }
        .publish(e);
        shares
    }

    /// Withdraws `amount` of underlying to `to`. Fails with
    /// `InsufficientLiquidity` when utilization leaves too little free.
    pub fn withdraw(e: &Env, from: Address, asset: Address, amount: i128, to: Address) -> i128 {
        from.require_auth();
        if amount <= 0 {
            panic_with_error!(e, VaultError::InvalidAmount);
        }
        let mut r = load(e, &asset);
        let have = shares_of(e, &from, &asset);
        // Round shares up so the vault never pays out more than it burns.
        let shares = (amount * ONE + r.index - 1) / r.index;
        if shares > have {
            panic_with_error!(e, VaultError::InsufficientShares);
        }
        if amount > available(&r) {
            panic_with_error!(e, VaultError::InsufficientLiquidity);
        }
        r.total_shares -= shares;
        save(e, &asset, &r);
        set_shares(e, &from, &asset, have - shares);
        TokenClient::new(e, &asset).transfer(&e.current_contract_address(), &to, &amount);
        Withdraw {
            from,
            asset,
            amount,
            shares,
            to,
        }
        .publish(e);
        amount
    }

    /// Underlying balance of `who` in `asset`.
    pub fn balance(e: &Env, who: Address, asset: Address) -> i128 {
        let r = load(e, &asset);
        shares_of(e, &who, &asset) * r.index / ONE
    }

    pub fn reserve(e: &Env, asset: Address) -> ReserveInfo {
        let r = load(e, &asset);
        ReserveInfo {
            asset,
            apr_bps: r.apr_bps,
            utilization_bps: r.utilization_bps,
            index: r.index,
            total_shares: r.total_shares,
            total_underlying: underlying(&r),
            available: available(&r),
        }
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{
        testutils::{Address as _, Ledger},
        token::StellarAssetClient,
    };

    fn setup() -> (Env, YieldVaultClient<'static>, Address, Address) {
        let e = Env::default();
        e.mock_all_auths();
        let admin = Address::generate(&e);
        let asset = e
            .register_stellar_asset_contract_v2(admin.clone())
            .address();
        let id = e.register(YieldVault, (admin.clone(),));
        let v = YieldVaultClient::new(&e, &id);
        v.add_reserve(&asset, &500);
        // Interest buffer.
        StellarAssetClient::new(&e, &asset).mint(&id, &(1_000 * ONE));
        (e, v, asset, admin)
    }

    #[test]
    fn deposit_accrues_and_withdraws() {
        let (e, v, asset, _) = setup();
        let u = Address::generate(&e);
        StellarAssetClient::new(&e, &asset).mint(&u, &(10_000 * ONE));
        v.deposit(&u, &asset, &(10_000 * ONE));
        e.ledger()
            .set_timestamp(e.ledger().timestamp() + 31_536_000);
        let bal = v.balance(&u, &asset);
        assert!(bal > 10_490 * ONE && bal <= 10_500 * ONE, "bal={bal}");
        v.withdraw(&u, &asset, &(10_000 * ONE), &u);
        assert_eq!(TokenClient::new(&e, &asset).balance(&u), 10_000 * ONE);
    }

    #[test]
    fn bank_run_blocks_withdrawals() {
        let (e, v, asset, _) = setup();
        let u = Address::generate(&e);
        StellarAssetClient::new(&e, &asset).mint(&u, &(1_000 * ONE));
        v.deposit(&u, &asset, &(1_000 * ONE));
        v.set_utilization(&asset, &9_900);
        assert!(v.try_withdraw(&u, &asset, &(500 * ONE), &u).is_err());
        assert!(v.try_withdraw(&u, &asset, &(5 * ONE), &u).is_ok());
    }

    #[test]
    fn cannot_withdraw_more_than_owned() {
        let (e, v, asset, _) = setup();
        let u = Address::generate(&e);
        StellarAssetClient::new(&e, &asset).mint(&u, &(100 * ONE));
        v.deposit(&u, &asset, &(100 * ONE));
        assert!(v.try_withdraw(&u, &asset, &(101 * ONE), &u).is_err());
    }
}
