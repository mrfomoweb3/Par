//! # GuardPolicy
//!
//! An OpenZeppelin smart-account `Policy` that limits what Par's agent key can
//! do. Safety lives here, on-chain, not in the agent's prompt.
//!
//! One shared contract serves many accounts and rules: config is stored per
//! `(smart_account, context_rule_id)`; the rolling daily notional is stored
//! per account so it is shared by every rule the account installs it on.
//!
//! Rules (each has a unit test):
//! 1. **Destination lock.** `token.transfer(from, to, amount)` only to an
//!    allowed pool or yield contract.
//!    **No unbacked transfers (1b).** A transfer must be covered by a
//!    swap/supply the policy approved earlier in the same authorization (same
//!    ledger), so the agent cannot gift tokens to a pool.
//! 2. **Function allowlist.** Pools: `swap`. Yield: `deposit`/`withdraw` (vault)
//!    or `submit` with supply/withdraw request types only (Blend; never borrow).
//!    Tokens: `transfer`.
//! 3. **Recipient = self.** Every `to`/`from`/`spender` is the account itself.
//! 4. **Slippage vs oracle.** `min_out >= amount_in · p_in / p_out · (1 − max_slippage)`
//!    using the median of fresh oracle answers. Without quorum, a swap is
//!    allowed only into the designated safe asset (the escape hatch).
//! 5. **Daily notional cap** over a rolling 24h.
//! 6. **Assets allowlist** for both swap legs and every yield request.
//! 7. An event on every allowed enforce. (A rejection reverts the transaction,
//!    so it shows as the typed error code instead.)
#![no_std]
#[cfg(test)]
extern crate std;

use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    panic_with_error, symbol_short, Address, Env, Symbol, TryFromVal, Val, Vec,
};
use stellar_accounts::{
    policies::Policy,
    smart_account::{ContextRule, Signer},
};

// ---------------------------------------------------------------- errors

/// Stable codes. The dashboard maps them to plain-English messages.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum GuardError {
    DestinationNotAllowed = 4101,
    FunctionNotAllowed = 4102,
    RecipientNotSelf = 4103,
    SlippageExceeded = 4104,
    DailyCapExceeded = 4105,
    AssetNotAllowed = 4106,
    OracleQuorumMissing = 4107,
    ContractNotAllowed = 4108,
    TransferNotBacked = 4109,
    NoSigner = 4110,
    NotInstalled = 4111,
    AlreadyInstalled = 4112,
    InvalidConfig = 4113,
    MalformedArgs = 4114,
}

// ---------------------------------------------------------------- types

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardParams {
    pub allowed_pools: Vec<Address>,
    pub allowed_yield: Vec<Address>,
    pub allowed_assets: Vec<Address>,
    /// SEP-40 oracles.
    pub oracles: Vec<Address>,
    /// The escape-hatch asset (e.g. tBILL).
    pub safe_asset: Address,
    /// Default 50 (0.5%).
    pub max_slippage_bps: u32,
    /// USD, 7 decimals, per rolling 24h.
    pub max_daily_notional: i128,
    /// Default 3.
    pub min_oracle_quorum: u32,
    /// Seconds after which an oracle answer is stale.
    pub max_oracle_age: u64,
}

/// SEP-40 asset (layout matches Reflector and our mock oracle).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

/// Blend v2 `Request` (fields in the same order as the pool's spec).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Request {
    pub address: Address,
    pub amount: i128,
    pub request_type: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpendEntry {
    pub timestamp: u64,
    pub notional: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Pending {
    pub ledger: u32,
    pub amount: i128,
}

#[contracttype]
enum Key {
    Config(Address, u32),
    Spend(Address),
    Pending(Address, Address, Address),
}

#[contractevent]
#[derive(Clone, Debug)]
pub struct Enforced {
    #[topic]
    pub account: Address,
    #[topic]
    pub rule_id: u32,
    pub function: Symbol,
    pub notional: i128,
    pub verdict: Symbol,
}

#[contractevent]
#[derive(Clone, Debug)]
pub struct Installed {
    #[topic]
    pub account: Address,
    #[topic]
    pub rule_id: u32,
}

#[contractevent]
#[derive(Clone, Debug)]
pub struct Uninstalled {
    #[topic]
    pub account: Address,
    #[topic]
    pub rule_id: u32,
}

#[allow(dead_code)]
#[contractclient(name = "Sep40Client")]
trait Sep40 {
    fn lastprice(e: Env, asset: Asset) -> Option<PriceData>;
    fn decimals(e: Env) -> u32;
}

// ---------------------------------------------------------------- constants

pub const BPS: i128 = 10_000;
/// Internal price scale: 14 decimals.
pub const PRICE_SCALE: i128 = 100_000_000_000_000;
const PRICE_DECIMALS: u32 = 14;
pub const WINDOW_SECS: u64 = 86_400;
const MAX_SPEND_ENTRIES: u32 = 500;
const DAY_IN_LEDGERS: u32 = 17_280;
const BUMP: u32 = 30 * DAY_IN_LEDGERS;
const THRESHOLD: u32 = BUMP - DAY_IN_LEDGERS;

// Blend request types allowed: Supply, Withdraw, SupplyCollateral, WithdrawCollateral.
const BLEND_SUPPLY: u32 = 0;
const BLEND_WITHDRAW: u32 = 1;
const BLEND_SUPPLY_COLLATERAL: u32 = 2;
const BLEND_WITHDRAW_COLLATERAL: u32 = 3;

// ---------------------------------------------------------------- contract

#[contract]
pub struct GuardPolicy;

#[contractimpl]
impl Policy for GuardPolicy {
    type AccountParams = GuardParams;

    fn enforce(
        e: &Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();
        if authenticated_signers.is_empty() {
            panic_with_error!(e, GuardError::NoSigner);
        }
        let cfg = load_config(e, &smart_account, context_rule.id);

        let Context::Contract(ContractContext {
            contract,
            fn_name,
            args,
        }) = context
        else {
            panic_with_error!(e, GuardError::FunctionNotAllowed)
        };

        let notional = if cfg.allowed_pools.contains(&contract) {
            enforce_pool(e, &cfg, &smart_account, &contract, &fn_name, &args)
        } else if cfg.allowed_yield.contains(&contract) {
            enforce_yield(e, &cfg, &smart_account, &contract, &fn_name, &args)
        } else if cfg.allowed_assets.contains(&contract) {
            enforce_token(e, &cfg, &smart_account, &contract, &fn_name, &args)
        } else {
            panic_with_error!(e, GuardError::ContractNotAllowed)
        };

        Enforced {
            account: smart_account,
            rule_id: context_rule.id,
            function: fn_name,
            notional,
            verdict: symbol_short!("allow"),
        }
        .publish(e);
    }

    fn install(
        e: &Env,
        install_params: GuardParams,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();
        validate(e, &install_params);
        let key = Key::Config(smart_account.clone(), context_rule.id);
        if e.storage().persistent().has(&key) {
            panic_with_error!(e, GuardError::AlreadyInstalled);
        }
        e.storage().persistent().set(&key, &install_params);
        e.storage().persistent().extend_ttl(&key, THRESHOLD, BUMP);
        Installed {
            account: smart_account,
            rule_id: context_rule.id,
        }
        .publish(e);
    }

    fn uninstall(e: &Env, context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();
        let key = Key::Config(smart_account.clone(), context_rule.id);
        if !e.storage().persistent().has(&key) {
            panic_with_error!(e, GuardError::NotInstalled);
        }
        e.storage().persistent().remove(&key);
        Uninstalled {
            account: smart_account,
            rule_id: context_rule.id,
        }
        .publish(e);
    }
}

#[contractimpl]
impl GuardPolicy {
    /// Installed config for `(account, rule_id)`.
    pub fn config(e: &Env, account: Address, rule_id: u32) -> Option<GuardParams> {
        e.storage().persistent().get(&Key::Config(account, rule_id))
    }

    /// USD notional (7 decimals) moved by `account` in the last 24h.
    pub fn spent_24h(e: &Env, account: Address) -> i128 {
        let now = e.ledger().timestamp();
        let h: Vec<SpendEntry> = e
            .storage()
            .persistent()
            .get(&Key::Spend(account))
            .unwrap_or(Vec::new(e));
        h.iter()
            .filter(|x| x.timestamp + WINDOW_SECS > now)
            .map(|x| x.notional)
            .sum()
    }

    /// Median fresh price (14 decimals) of `token` across `oracles`, and the
    /// number of fresh answers. Exposed so the agent's precheck can use the
    /// exact number the chain will use.
    pub fn oracle_median(
        e: &Env,
        oracles: Vec<Address>,
        token: Address,
        max_age: u64,
    ) -> (i128, u32) {
        median_price(e, &oracles, &token, max_age)
    }
}

// ---------------------------------------------------------------- helpers

fn validate(e: &Env, p: &GuardParams) {
    let ok = p.max_slippage_bps <= 10_000
        && p.max_daily_notional > 0
        && p.min_oracle_quorum >= 1
        && p.min_oracle_quorum <= p.oracles.len()
        && p.max_oracle_age > 0
        && p.allowed_assets.contains(&p.safe_asset)
        && !p.allowed_assets.is_empty();
    if !ok {
        panic_with_error!(e, GuardError::InvalidConfig);
    }
}

fn load_config(e: &Env, account: &Address, rule_id: u32) -> GuardParams {
    let key = Key::Config(account.clone(), rule_id);
    let cfg: GuardParams = e
        .storage()
        .persistent()
        .get(&key)
        .unwrap_or_else(|| panic_with_error!(e, GuardError::NotInstalled));
    e.storage().persistent().extend_ttl(&key, THRESHOLD, BUMP);
    cfg
}

fn arg<T: TryFromVal<Env, Val>>(e: &Env, args: &Vec<Val>, i: u32) -> T {
    let v = args
        .get(i)
        .unwrap_or_else(|| panic_with_error!(e, GuardError::MalformedArgs));
    T::try_from_val(e, &v).unwrap_or_else(|_| panic_with_error!(e, GuardError::MalformedArgs))
}

fn require_self(e: &Env, account: &Address, who: &Address) {
    if who != account {
        panic_with_error!(e, GuardError::RecipientNotSelf);
    }
}

fn require_asset(e: &Env, cfg: &GuardParams, token: &Address) {
    if !cfg.allowed_assets.contains(token) {
        panic_with_error!(e, GuardError::AssetNotAllowed);
    }
}

/// Median of fresh answers, scaled to 14 decimals, with the fresh count.
fn median_price(e: &Env, oracles: &Vec<Address>, token: &Address, max_age: u64) -> (i128, u32) {
    let now = e.ledger().timestamp();
    let asset = Asset::Stellar(token.clone());
    let mut fresh: Vec<i128> = Vec::new(e);
    for o in oracles.iter() {
        let c = Sep40Client::new(e, &o);
        let Ok(Ok(Some(p))) = c.try_lastprice(&asset) else {
            continue;
        };
        let Ok(Ok(dec)) = c.try_decimals() else {
            continue;
        };
        if p.price <= 0 || p.timestamp > now || now - p.timestamp > max_age || dec > PRICE_DECIMALS
        {
            continue;
        }
        let scaled = p.price.checked_mul(10i128.pow(PRICE_DECIMALS - dec));
        let Some(scaled) = scaled else { continue };
        // Insertion sort; at most a handful of oracles.
        let mut i = fresh.len();
        fresh.push_back(scaled);
        while i > 0 && fresh.get_unchecked(i - 1) > scaled {
            fresh.set(i, fresh.get_unchecked(i - 1));
            fresh.set(i - 1, scaled);
            i -= 1;
        }
    }
    let n = fresh.len();
    if n == 0 {
        return (0, 0);
    }
    let m = if n % 2 == 1 {
        fresh.get_unchecked(n / 2)
    } else {
        (fresh.get_unchecked(n / 2 - 1) + fresh.get_unchecked(n / 2)) / 2
    };
    (m, n)
}

/// USD value (7 decimals) of `amount` (7 decimals) at `price` (14 decimals).
fn usd(e: &Env, amount: i128, price: i128) -> i128 {
    amount
        .checked_mul(price)
        .map(|v| v / PRICE_SCALE)
        .unwrap_or_else(|| panic_with_error!(e, GuardError::MalformedArgs))
}

/// USD value of `amount` of `token`, falling back to $1 when there is no quorum.
fn notional_of(e: &Env, cfg: &GuardParams, token: &Address, amount: i128) -> i128 {
    let (p, n) = median_price(e, &cfg.oracles, token, cfg.max_oracle_age);
    if n >= cfg.min_oracle_quorum {
        usd(e, amount, p)
    } else {
        amount
    }
}

fn charge_daily(e: &Env, cfg: &GuardParams, account: &Address, notional: i128) {
    if notional <= 0 {
        return;
    }
    let key = Key::Spend(account.clone());
    let now = e.ledger().timestamp();
    let h: Vec<SpendEntry> = e.storage().persistent().get(&key).unwrap_or(Vec::new(e));
    let mut kept: Vec<SpendEntry> = Vec::new(e);
    let mut total: i128 = 0;
    for x in h.iter() {
        if x.timestamp + WINDOW_SECS > now {
            total += x.notional;
            kept.push_back(x);
        }
    }
    if total + notional > cfg.max_daily_notional || kept.len() >= MAX_SPEND_ENTRIES {
        panic_with_error!(e, GuardError::DailyCapExceeded);
    }
    kept.push_back(SpendEntry {
        timestamp: now,
        notional,
    });
    e.storage().persistent().set(&key, &kept);
    e.storage().persistent().extend_ttl(&key, THRESHOLD, BUMP);
}

/// Records that `account` may transfer `amount` of `token` to `dest` within
/// this ledger (consumed by the token's own `transfer` context).
fn add_pending(e: &Env, account: &Address, token: &Address, dest: &Address, amount: i128) {
    let key = Key::Pending(account.clone(), token.clone(), dest.clone());
    let ledger = e.ledger().sequence();
    let cur: Option<Pending> = e.storage().temporary().get(&key);
    let base = match cur {
        Some(p) if p.ledger == ledger => p.amount,
        _ => 0,
    };
    e.storage().temporary().set(
        &key,
        &Pending {
            ledger,
            amount: base + amount,
        },
    );
}

fn consume_pending(e: &Env, account: &Address, token: &Address, dest: &Address, amount: i128) {
    let key = Key::Pending(account.clone(), token.clone(), dest.clone());
    let ledger = e.ledger().sequence();
    let cur: Option<Pending> = e.storage().temporary().get(&key);
    match cur {
        Some(p) if p.ledger == ledger && p.amount >= amount => {
            let left = p.amount - amount;
            if left == 0 {
                e.storage().temporary().remove(&key);
            } else {
                e.storage().temporary().set(
                    &key,
                    &Pending {
                        ledger,
                        amount: left,
                    },
                );
            }
        }
        _ => panic_with_error!(e, GuardError::TransferNotBacked),
    }
}

// ---------------------------------------------------------------- pool

/// `swap(from, token_in, token_out, amount_in, min_out, to)`
fn enforce_pool(
    e: &Env,
    cfg: &GuardParams,
    account: &Address,
    pool: &Address,
    fn_name: &Symbol,
    args: &Vec<Val>,
) -> i128 {
    if *fn_name != symbol_short!("swap") {
        panic_with_error!(e, GuardError::FunctionNotAllowed);
    }
    let from: Address = arg(e, args, 0);
    let token_in: Address = arg(e, args, 1);
    let token_out: Address = arg(e, args, 2);
    let amount_in: i128 = arg(e, args, 3);
    let min_out: i128 = arg(e, args, 4);
    let to: Address = arg(e, args, 5);
    if amount_in <= 0 || min_out < 0 {
        panic_with_error!(e, GuardError::MalformedArgs);
    }

    require_self(e, account, &from);
    require_self(e, account, &to);
    require_asset(e, cfg, &token_in);
    require_asset(e, cfg, &token_out);

    let (p_in, n_in) = median_price(e, &cfg.oracles, &token_in, cfg.max_oracle_age);
    let (p_out, n_out) = median_price(e, &cfg.oracles, &token_out, cfg.max_oracle_age);
    let quorum = n_in >= cfg.min_oracle_quorum && n_out >= cfg.min_oracle_quorum;

    let notional = if quorum {
        // expected_out = amount_in · p_in / p_out
        let expected = amount_in
            .checked_mul(p_in)
            .and_then(|v| v.checked_div(p_out))
            .unwrap_or_else(|| panic_with_error!(e, GuardError::MalformedArgs));
        let floor = expected * (BPS - cfg.max_slippage_bps as i128) / BPS;
        if min_out < floor {
            panic_with_error!(e, GuardError::SlippageExceeded);
        }
        usd(e, amount_in, p_in)
    } else if token_out == cfg.safe_asset {
        // Escape hatch: stale oracles never trap funds in a failing asset.
        amount_in
    } else {
        panic_with_error!(e, GuardError::OracleQuorumMissing)
    };

    charge_daily(e, cfg, account, notional);
    add_pending(e, account, &token_in, pool, amount_in);
    notional
}

// ---------------------------------------------------------------- yield

fn enforce_yield(
    e: &Env,
    cfg: &GuardParams,
    account: &Address,
    yield_contract: &Address,
    fn_name: &Symbol,
    args: &Vec<Val>,
) -> i128 {
    if *fn_name == symbol_short!("deposit") {
        // deposit(from, asset, amount)
        let from: Address = arg(e, args, 0);
        let asset: Address = arg(e, args, 1);
        let amount: i128 = arg(e, args, 2);
        require_self(e, account, &from);
        require_asset(e, cfg, &asset);
        if amount <= 0 {
            panic_with_error!(e, GuardError::MalformedArgs);
        }
        let n = notional_of(e, cfg, &asset, amount);
        charge_daily(e, cfg, account, n);
        add_pending(e, account, &asset, yield_contract, amount);
        n
    } else if *fn_name == symbol_short!("withdraw") {
        // withdraw(from, asset, amount, to) — moving money home is never capped.
        let from: Address = arg(e, args, 0);
        let asset: Address = arg(e, args, 1);
        let to: Address = arg(e, args, 3);
        require_self(e, account, &from);
        require_self(e, account, &to);
        require_asset(e, cfg, &asset);
        0
    } else if *fn_name == symbol_short!("submit") {
        // Blend: submit(from, spender, to, requests)
        let from: Address = arg(e, args, 0);
        let spender: Address = arg(e, args, 1);
        let to: Address = arg(e, args, 2);
        let requests: Vec<Request> = arg(e, args, 3);
        require_self(e, account, &from);
        require_self(e, account, &spender);
        require_self(e, account, &to);
        let mut total = 0i128;
        for r in requests.iter() {
            require_asset(e, cfg, &r.address);
            if r.amount <= 0 {
                panic_with_error!(e, GuardError::MalformedArgs);
            }
            match r.request_type {
                BLEND_SUPPLY | BLEND_SUPPLY_COLLATERAL => {
                    let n = notional_of(e, cfg, &r.address, r.amount);
                    total += n;
                    add_pending(e, account, &r.address, yield_contract, r.amount);
                }
                BLEND_WITHDRAW | BLEND_WITHDRAW_COLLATERAL => {}
                // Borrow, repay, auctions: never.
                _ => panic_with_error!(e, GuardError::FunctionNotAllowed),
            }
        }
        charge_daily(e, cfg, account, total);
        total
    } else {
        panic_with_error!(e, GuardError::FunctionNotAllowed)
    }
}

// ---------------------------------------------------------------- token

/// `transfer(from, to, amount)`
fn enforce_token(
    e: &Env,
    cfg: &GuardParams,
    account: &Address,
    token: &Address,
    fn_name: &Symbol,
    args: &Vec<Val>,
) -> i128 {
    if *fn_name != symbol_short!("transfer") {
        panic_with_error!(e, GuardError::FunctionNotAllowed);
    }
    let from: Address = arg(e, args, 0);
    let to: Address = arg(e, args, 1);
    let amount: i128 = arg(e, args, 2);
    require_self(e, account, &from);
    if !(cfg.allowed_pools.contains(&to) || cfg.allowed_yield.contains(&to)) {
        panic_with_error!(e, GuardError::DestinationNotAllowed);
    }
    if amount <= 0 {
        panic_with_error!(e, GuardError::MalformedArgs);
    }
    consume_pending(e, account, token, &to, amount);
    0
}

#[cfg(test)]
mod test;
