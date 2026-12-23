//! Curve-style two-asset StableSwap pool.
//!
//! Reserves are tracked internally (not read from token balances), so a
//! donation cannot move the price. LP shares are kept in contract storage.
#![no_std]
#[cfg(test)]
extern crate std;

pub mod math;

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error,
    token::TokenClient, Address, Env,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum PoolError {
    NotInitialized = 1,
    InvalidToken = 2,
    InvalidAmount = 3,
    SlippageExceeded = 4,
    MathOverflow = 5,
    InsufficientShares = 6,
    InsufficientLiquidity = 7,
    InvalidParams = 8,
}

#[contracttype]
enum Key {
    Admin,
    TokenA,
    TokenB,
    Amp,
    FeeBps,
    ReserveA,
    ReserveB,
    TotalShares,
    Shares(Address),
}

#[contractevent]
#[derive(Clone, Debug)]
pub struct Swap {
    #[topic]
    pub from: Address,
    pub token_in: Address,
    pub token_out: Address,
    pub amount_in: i128,
    pub amount_out: i128,
    pub fee: i128,
    pub to: Address,
    pub reserve_a: i128,
    pub reserve_b: i128,
}

#[contractevent]
#[derive(Clone, Debug)]
pub struct Liquidity {
    #[topic]
    pub provider: Address,
    pub amount_a: i128,
    pub amount_b: i128,
    pub shares: i128,
    pub added: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PoolInfo {
    pub token_a: Address,
    pub token_b: Address,
    pub reserve_a: i128,
    pub reserve_b: i128,
    pub amp: u32,
    pub fee_bps: u32,
    pub total_shares: i128,
}

const DAY_IN_LEDGERS: u32 = 17_280;
const BUMP: u32 = 30 * DAY_IN_LEDGERS;
const THRESHOLD: u32 = BUMP - DAY_IN_LEDGERS;
/// 7-decimal fixed point (all Stellar asset contracts use 7 decimals).
const ONE: i128 = 10_000_000;

#[contract]
pub struct StablePool;

fn get_i128(e: &Env, k: &Key) -> i128 {
    e.storage().instance().get(k).unwrap_or(0)
}

fn addr(e: &Env, k: &Key) -> Address {
    e.storage()
        .instance()
        .get(k)
        .unwrap_or_else(|| panic_with_error!(e, PoolError::NotInitialized))
}

fn amp(e: &Env) -> i128 {
    e.storage()
        .instance()
        .get::<_, u32>(&Key::Amp)
        .unwrap_or(100) as i128
}

fn fee_bps(e: &Env) -> i128 {
    e.storage()
        .instance()
        .get::<_, u32>(&Key::FeeBps)
        .unwrap_or(4) as i128
}

fn bump(e: &Env) {
    e.storage().instance().extend_ttl(THRESHOLD, BUMP);
}

fn shares_of(e: &Env, who: &Address) -> i128 {
    let k = Key::Shares(who.clone());
    let v: i128 = e.storage().persistent().get(&k).unwrap_or(0);
    if v > 0 {
        e.storage().persistent().extend_ttl(&k, THRESHOLD, BUMP);
    }
    v
}

fn set_shares(e: &Env, who: &Address, v: i128) {
    let k = Key::Shares(who.clone());
    if v == 0 {
        e.storage().persistent().remove(&k);
    } else {
        e.storage().persistent().set(&k, &v);
        e.storage().persistent().extend_ttl(&k, THRESHOLD, BUMP);
    }
}

/// Returns `(input_is_a, reserve_in, reserve_out)` or panics on a foreign token.
fn orient(e: &Env, token_in: &Address, token_out: &Address) -> (bool, i128, i128) {
    let a = addr(e, &Key::TokenA);
    let b = addr(e, &Key::TokenB);
    let ra = get_i128(e, &Key::ReserveA);
    let rb = get_i128(e, &Key::ReserveB);
    if *token_in == a && *token_out == b {
        (true, ra, rb)
    } else if *token_in == b && *token_out == a {
        (false, rb, ra)
    } else {
        panic_with_error!(e, PoolError::InvalidToken)
    }
}

#[contractimpl]
impl StablePool {
    pub fn __constructor(
        e: &Env,
        admin: Address,
        token_a: Address,
        token_b: Address,
        amp: u32,
        fee_bps: u32,
    ) {
        if token_a == token_b || amp == 0 || amp > 10_000 || fee_bps > 1_000 {
            panic_with_error!(e, PoolError::InvalidParams);
        }
        let s = e.storage().instance();
        s.set(&Key::Admin, &admin);
        s.set(&Key::TokenA, &token_a);
        s.set(&Key::TokenB, &token_b);
        s.set(&Key::Amp, &amp);
        s.set(&Key::FeeBps, &fee_bps);
        s.set(&Key::ReserveA, &0i128);
        s.set(&Key::ReserveB, &0i128);
        s.set(&Key::TotalShares, &0i128);
    }

    /// Deposits both tokens and mints LP shares. An imbalanced deposit pays
    /// half the swap fee on the imbalanced part (as Curve does), so adding
    /// one-sided and removing balanced is never a fee-free swap.
    pub fn add_liquidity(
        e: &Env,
        from: Address,
        amount_a: i128,
        amount_b: i128,
        min_shares: i128,
    ) -> i128 {
        from.require_auth();
        if amount_a < 0 || amount_b < 0 || (amount_a == 0 && amount_b == 0) {
            panic_with_error!(e, PoolError::InvalidAmount);
        }
        bump(e);
        let amp = amp(e);
        let ra = get_i128(e, &Key::ReserveA);
        let rb = get_i128(e, &Key::ReserveB);
        let total = get_i128(e, &Key::TotalShares);
        let na = ra
            .checked_add(amount_a)
            .unwrap_or_else(|| panic_with_error!(e, PoolError::MathOverflow));
        let nb = rb
            .checked_add(amount_b)
            .unwrap_or_else(|| panic_with_error!(e, PoolError::MathOverflow));

        let minted = if total == 0 {
            if amount_a == 0 || amount_b == 0 {
                panic_with_error!(e, PoolError::InvalidAmount);
            }
            math::get_d(na, nb, amp)
                .unwrap_or_else(|| panic_with_error!(e, PoolError::MathOverflow))
        } else {
            let d0 = math::get_d(ra, rb, amp)
                .unwrap_or_else(|| panic_with_error!(e, PoolError::MathOverflow));
            let d1 = math::get_d(na, nb, amp)
                .unwrap_or_else(|| panic_with_error!(e, PoolError::MathOverflow));
            if d1 <= d0 {
                panic_with_error!(e, PoolError::InvalidAmount);
            }
            // Imbalance fee: fee * n / (4 (n - 1)) = fee / 2 for n = 2.
            let f = fee_bps(e) / 2;
            let ideal_a = d1 * ra / d0;
            let ideal_b = d1 * rb / d0;
            let fa = f * (ideal_a - na).abs() / math::BPS;
            let fb = f * (ideal_b - nb).abs() / math::BPS;
            let d2 = math::get_d(na - fa, nb - fb, amp)
                .unwrap_or_else(|| panic_with_error!(e, PoolError::MathOverflow));
            total
                .checked_mul(d2 - d0)
                .and_then(|v| v.checked_div(d0))
                .unwrap_or_else(|| panic_with_error!(e, PoolError::MathOverflow))
        };
        if minted <= 0 || minted < min_shares {
            panic_with_error!(e, PoolError::SlippageExceeded);
        }

        let ta = addr(e, &Key::TokenA);
        let tb = addr(e, &Key::TokenB);
        let me = e.current_contract_address();
        if amount_a > 0 {
            TokenClient::new(e, &ta).transfer(&from, &me, &amount_a);
        }
        if amount_b > 0 {
            TokenClient::new(e, &tb).transfer(&from, &me, &amount_b);
        }
        e.storage().instance().set(&Key::ReserveA, &na);
        e.storage().instance().set(&Key::ReserveB, &nb);
        e.storage()
            .instance()
            .set(&Key::TotalShares, &(total + minted));
        set_shares(e, &from, shares_of(e, &from) + minted);
        Liquidity {
            provider: from,
            amount_a,
            amount_b,
            shares: minted,
            added: true,
        }
        .publish(e);
        minted
    }

    /// Burns `shares` and returns both tokens pro rata.
    pub fn remove_liquidity(
        e: &Env,
        from: Address,
        shares: i128,
        min_a: i128,
        min_b: i128,
    ) -> (i128, i128) {
        from.require_auth();
        bump(e);
        let have = shares_of(e, &from);
        if shares <= 0 || shares > have {
            panic_with_error!(e, PoolError::InsufficientShares);
        }
        let total = get_i128(e, &Key::TotalShares);
        let ra = get_i128(e, &Key::ReserveA);
        let rb = get_i128(e, &Key::ReserveB);
        let out_a = ra
            .checked_mul(shares)
            .map(|v| v / total)
            .unwrap_or_else(|| panic_with_error!(e, PoolError::MathOverflow));
        let out_b = rb
            .checked_mul(shares)
            .map(|v| v / total)
            .unwrap_or_else(|| panic_with_error!(e, PoolError::MathOverflow));
        if out_a < min_a || out_b < min_b {
            panic_with_error!(e, PoolError::SlippageExceeded);
        }
        e.storage().instance().set(&Key::ReserveA, &(ra - out_a));
        e.storage().instance().set(&Key::ReserveB, &(rb - out_b));
        e.storage()
            .instance()
            .set(&Key::TotalShares, &(total - shares));
        set_shares(e, &from, have - shares);
        let me = e.current_contract_address();
        if out_a > 0 {
            TokenClient::new(e, &addr(e, &Key::TokenA)).transfer(&me, &from, &out_a);
        }
        if out_b > 0 {
            TokenClient::new(e, &addr(e, &Key::TokenB)).transfer(&me, &from, &out_b);
        }
        Liquidity {
            provider: from,
            amount_a: out_a,
            amount_b: out_b,
            shares,
            added: false,
        }
        .publish(e);
        (out_a, out_b)
    }

    /// Swaps `amount_in` of `token_in` from `from` for at least `min_out` of
    /// `token_out`, paid to `to`. The pool pulls `token_in` with
    /// `token.transfer(from, pool, amount_in)`.
    pub fn swap(
        e: &Env,
        from: Address,
        token_in: Address,
        token_out: Address,
        amount_in: i128,
        min_out: i128,
        to: Address,
    ) -> i128 {
        from.require_auth();
        if amount_in <= 0 || min_out < 0 {
            panic_with_error!(e, PoolError::InvalidAmount);
        }
        bump(e);
        let (in_is_a, r_in, r_out) = orient(e, &token_in, &token_out);
        let (out, fee) = math::get_dy(r_in, r_out, amount_in, amp(e), fee_bps(e))
            .unwrap_or_else(|| panic_with_error!(e, PoolError::InsufficientLiquidity));
        if out < min_out {
            panic_with_error!(e, PoolError::SlippageExceeded);
        }
        let new_in = r_in + amount_in;
        let new_out = r_out - out;
        let (ra, rb) = if in_is_a {
            (new_in, new_out)
        } else {
            (new_out, new_in)
        };
        e.storage().instance().set(&Key::ReserveA, &ra);
        e.storage().instance().set(&Key::ReserveB, &rb);

        let me = e.current_contract_address();
        TokenClient::new(e, &token_in).transfer(&from, &me, &amount_in);
        TokenClient::new(e, &token_out).transfer(&me, &to, &out);
        Swap {
            from,
            token_in,
            token_out,
            amount_in,
            amount_out: out,
            fee,
            to,
            reserve_a: ra,
            reserve_b: rb,
        }
        .publish(e);
        out
    }

    /// Quote: output after fee for `amount_in` of `token_in`.
    pub fn get_dy(e: &Env, token_in: Address, token_out: Address, amount_in: i128) -> i128 {
        let (_, r_in, r_out) = orient(e, &token_in, &token_out);
        math::get_dy(r_in, r_out, amount_in, amp(e), fee_bps(e))
            .map(|(dy, _)| dy)
            .unwrap_or(0)
    }

    pub fn reserves(e: &Env) -> (i128, i128) {
        (get_i128(e, &Key::ReserveA), get_i128(e, &Key::ReserveB))
    }

    pub fn tokens(e: &Env) -> (Address, Address) {
        (addr(e, &Key::TokenA), addr(e, &Key::TokenB))
    }

    pub fn info(e: &Env) -> PoolInfo {
        PoolInfo {
            token_a: addr(e, &Key::TokenA),
            token_b: addr(e, &Key::TokenB),
            reserve_a: get_i128(e, &Key::ReserveA),
            reserve_b: get_i128(e, &Key::ReserveB),
            amp: amp(e) as u32,
            fee_bps: fee_bps(e) as u32,
            total_shares: get_i128(e, &Key::TotalShares),
        }
    }

    pub fn shares(e: &Env, who: Address) -> i128 {
        shares_of(e, &who)
    }

    /// Value of one LP share in 7-decimal units (D / total shares).
    pub fn virtual_price(e: &Env) -> i128 {
        let total = get_i128(e, &Key::TotalShares);
        if total == 0 {
            return 0;
        }
        let d = math::get_d(
            get_i128(e, &Key::ReserveA),
            get_i128(e, &Key::ReserveB),
            amp(e),
        )
        .unwrap_or(0);
        d.checked_mul(ONE).map(|v| v / total).unwrap_or(0)
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{testutils::Address as _, token::StellarAssetClient};

    const ONE: i128 = 10_000_000;

    struct Fixture {
        e: Env,
        pool: StablePoolClient<'static>,
        a: Address,
        b: Address,
        lp: Address,
    }

    fn setup() -> Fixture {
        let e = Env::default();
        e.mock_all_auths();
        let admin = Address::generate(&e);
        let a = e
            .register_stellar_asset_contract_v2(admin.clone())
            .address();
        let b = e
            .register_stellar_asset_contract_v2(admin.clone())
            .address();
        let id = e.register(
            StablePool,
            (admin.clone(), a.clone(), b.clone(), 200u32, 4u32),
        );
        let pool = StablePoolClient::new(&e, &id);
        let lp = Address::generate(&e);
        StellarAssetClient::new(&e, &a).mint(&lp, &(10_000_000 * ONE));
        StellarAssetClient::new(&e, &b).mint(&lp, &(10_000_000 * ONE));
        pool.add_liquidity(&lp, &(1_000_000 * ONE), &(1_000_000 * ONE), &0);
        Fixture { e, pool, a, b, lp }
    }

    #[test]
    fn swap_moves_reserves_and_pays_recipient() {
        let f = setup();
        let user = Address::generate(&f.e);
        StellarAssetClient::new(&f.e, &f.a).mint(&user, &(10_000 * ONE));
        let quote = f.pool.get_dy(&f.a, &f.b, &(10_000 * ONE));
        let out = f
            .pool
            .swap(&user, &f.a, &f.b, &(10_000 * ONE), &quote, &user);
        assert_eq!(out, quote);
        assert_eq!(TokenClient::new(&f.e, &f.b).balance(&user), out);
        let (ra, rb) = f.pool.reserves();
        assert_eq!(ra, 1_010_000 * ONE);
        assert_eq!(rb, 1_000_000 * ONE - out);
    }

    #[test]
    fn swap_rejects_below_min_out() {
        let f = setup();
        let user = Address::generate(&f.e);
        StellarAssetClient::new(&f.e, &f.a).mint(&user, &(100 * ONE));
        assert!(f
            .pool
            .try_swap(&user, &f.a, &f.b, &(100 * ONE), &(100 * ONE), &user)
            .is_err());
    }

    #[test]
    fn foreign_token_rejected() {
        let f = setup();
        let other = Address::generate(&f.e);
        assert!(f.pool.try_get_dy(&other, &f.b, &ONE).is_err());
    }

    #[test]
    fn dump_skews_price() {
        let f = setup();
        let whale = Address::generate(&f.e);
        StellarAssetClient::new(&f.e, &f.a).mint(&whale, &(900_000 * ONE));
        let before = f.pool.get_dy(&f.a, &f.b, &(10_000 * ONE));
        f.pool
            .swap(&whale, &f.a, &f.b, &(900_000 * ONE), &0, &whale);
        let after = f.pool.get_dy(&f.a, &f.b, &(10_000 * ONE));
        assert!(after < before * 95 / 100, "before={before} after={after}");
    }

    #[test]
    fn remove_liquidity_returns_pro_rata() {
        let f = setup();
        let s = f.pool.shares(&f.lp);
        let (oa, ob) = f.pool.remove_liquidity(&f.lp, &(s / 2), &0, &0);
        assert_eq!(oa, 500_000 * ONE);
        assert_eq!(ob, 500_000 * ONE);
        assert!(f.pool.virtual_price() >= ONE - 1);
    }

    #[test]
    fn imbalanced_add_then_remove_is_not_free_swap() {
        let f = setup();
        let u = Address::generate(&f.e);
        StellarAssetClient::new(&f.e, &f.a).mint(&u, &(100_000 * ONE));
        let s = f.pool.add_liquidity(&u, &(100_000 * ONE), &0, &0);
        let (oa, ob) = f.pool.remove_liquidity(&u, &s, &0, &0);
        assert!(oa + ob < 100_000 * ONE);
    }
}
