mod e2e;
mod unit;

use par_mock_oracle::{Asset as OAsset, MockOracle, MockOracleClient};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    Address, Env, String, Symbol, Vec,
};

use crate::GuardParams;

pub const ONE: i128 = 10_000_000;
pub const T0: u64 = 1_750_000_000;

/// Four mock SEP-40 oracles, all reporting `price` for every token.
pub fn oracles(e: &Env, admin: &Address, n: u32) -> Vec<Address> {
    let mut v = Vec::new(e);
    for i in 0..n {
        let name = match i {
            0 => "Pyth (mock)",
            1 => "RedStone (mock)",
            2 => "Chainlink (mock)",
            _ => "Reflector (mock)",
        };
        let id = e.register(
            MockOracle,
            (
                admin.clone(),
                String::from_str(e, name),
                7u32,
                300u32,
                OAsset::Other(Symbol::new(e, "USD")),
            ),
        );
        v.push_back(id);
    }
    v
}

pub fn set_price_all(e: &Env, oracles: &Vec<Address>, token: &Address, price: i128) {
    for o in oracles.iter() {
        MockOracleClient::new(e, &o).set_price(&OAsset::Stellar(token.clone()), &price);
    }
}

pub fn set_price_one(e: &Env, oracle: &Address, token: &Address, price: i128) {
    MockOracleClient::new(e, oracle).set_price(&OAsset::Stellar(token.clone()), &price);
}

pub fn now(e: &Env, t: u64) {
    e.ledger().set_timestamp(t);
}

pub fn params(
    e: &Env,
    pools: &[&Address],
    yields: &[&Address],
    assets: &[&Address],
    oracles: &Vec<Address>,
    safe: &Address,
) -> GuardParams {
    let mut p = Vec::new(e);
    for x in pools {
        p.push_back((*x).clone());
    }
    let mut y = Vec::new(e);
    for x in yields {
        y.push_back((*x).clone());
    }
    let mut a = Vec::new(e);
    for x in assets {
        a.push_back((*x).clone());
    }
    GuardParams {
        allowed_pools: p,
        allowed_yield: y,
        allowed_assets: a,
        oracles: oracles.clone(),
        safe_asset: safe.clone(),
        max_slippage_bps: 50,
        max_daily_notional: 100_000 * ONE,
        min_oracle_quorum: 3,
        max_oracle_age: 600,
    }
}

pub fn generate(e: &Env) -> Address {
    Address::generate(e)
}
