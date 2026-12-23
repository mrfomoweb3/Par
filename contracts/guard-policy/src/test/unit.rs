//! Unit tests: `enforce` is called directly with hand-built contexts.
//! Each rule in the module docs has at least one test here.

use soroban_sdk::{
    auth::{Context, ContractContext},
    symbol_short, vec, Address, Env, IntoVal, String, Symbol, Val, Vec,
};
use stellar_accounts::smart_account::{ContextRule, ContextRuleType, Signer};

use super::*;
use crate::{GuardError, GuardPolicy, GuardPolicyClient, Request};

struct F {
    e: Env,
    g: GuardPolicyClient<'static>,
    account: Address,
    oracles: Vec<Address>,
    pool: Address,
    vault: Address,
    blend: Address,
    usdc: Address,
    pyusd: Address,
    tbill: Address,
    stranger_token: Address,
    rule: ContextRule,
    signers: Vec<Signer>,
}

fn rule(e: &Env, id: u32, target: &Address) -> ContextRule {
    ContextRule {
        id,
        context_type: ContextRuleType::CallContract(target.clone()),
        name: String::from_str(e, "agent"),
        signers: Vec::new(e),
        signer_ids: Vec::new(e),
        policies: Vec::new(e),
        policy_ids: Vec::new(e),
        valid_until: None,
    }
}

fn setup() -> F {
    let e = Env::default();
    e.mock_all_auths();
    now(&e, T0);
    let admin = generate(&e);
    let account = generate(&e);
    let os = oracles(&e, &admin, 4);
    let pool = generate(&e);
    let vault = generate(&e);
    let blend = generate(&e);
    let usdc = generate(&e);
    let pyusd = generate(&e);
    let tbill = generate(&e);
    let stranger_token = generate(&e);
    for t in [&usdc, &pyusd, &tbill, &stranger_token] {
        set_price_all(&e, &os, t, ONE);
    }
    let id = e.register(GuardPolicy, ());
    let g = GuardPolicyClient::new(&e, &id);
    let p = params(
        &e,
        &[&pool],
        &[&vault, &blend],
        &[&usdc, &pyusd, &tbill],
        &os,
        &tbill,
    );
    let r = rule(&e, 7, &pool);
    g.install(&p, &r, &account);
    let signers = vec![&e, Signer::Delegated(generate(&e))];
    F {
        e,
        g,
        account,
        oracles: os,
        pool,
        vault,
        blend,
        usdc,
        pyusd,
        tbill,
        stranger_token,
        rule: r,
        signers,
    }
}

fn ctx(e: &Env, contract: &Address, f: &str, args: Vec<Val>) -> Context {
    Context::Contract(ContractContext {
        contract: contract.clone(),
        fn_name: Symbol::new(e, f),
        args,
    })
}

fn swap_ctx(
    f: &F,
    tin: &Address,
    tout: &Address,
    amt: i128,
    min_out: i128,
    to: &Address,
) -> Context {
    let args: Vec<Val> = (
        f.account.clone(),
        tin.clone(),
        tout.clone(),
        amt,
        min_out,
        to.clone(),
    )
        .into_val(&f.e);
    ctx(&f.e, &f.pool, "swap", args)
}

fn transfer_ctx(f: &F, token: &Address, to: &Address, amt: i128) -> Context {
    let args: Vec<Val> = (f.account.clone(), to.clone(), amt).into_val(&f.e);
    ctx(&f.e, token, "transfer", args)
}

fn blend_ctx(f: &F, request_type: u32, asset: &Address, amount: i128, to: &Address) -> Context {
    let reqs = vec![
        &f.e,
        Request {
            address: asset.clone(),
            amount,
            request_type,
        },
    ];
    let args: Vec<Val> = (f.account.clone(), f.account.clone(), to.clone(), reqs).into_val(&f.e);
    ctx(&f.e, &f.blend, "submit", args)
}

fn enforce(f: &F, c: Context) -> Result<(), soroban_sdk::Error> {
    match f.g.try_enforce(&c, &f.signers, &f.rule, &f.account) {
        Ok(_) => Ok(()),
        Err(Ok(err)) => Err(err),
        Err(Err(_)) => Err(soroban_sdk::Error::from_contract_error(0)),
    }
}

fn expect(r: Result<(), soroban_sdk::Error>, code: GuardError) {
    assert_eq!(r, Err(soroban_sdk::Error::from_contract_error(code as u32)));
}

// ------------------------------------------------------------ allows

#[test]
fn allows_valid_swap_then_backed_transfer() {
    let f = setup();
    let amt = 1_000 * ONE;
    assert_eq!(
        enforce(
            &f,
            swap_ctx(&f, &f.pyusd, &f.usdc, amt, amt * 996 / 1000, &f.account)
        ),
        Ok(())
    );
    assert_eq!(
        enforce(&f, transfer_ctx(&f, &f.pyusd, &f.pool, amt)),
        Ok(())
    );
    assert_eq!(f.g.spent_24h(&f.account), amt);
}

#[test]
fn allows_blend_supply_and_withdraw() {
    let f = setup();
    assert_eq!(
        enforce(&f, blend_ctx(&f, 0, &f.usdc, 500 * ONE, &f.account)),
        Ok(())
    );
    assert_eq!(
        enforce(&f, transfer_ctx(&f, &f.usdc, &f.blend, 500 * ONE)),
        Ok(())
    );
    assert_eq!(
        enforce(&f, blend_ctx(&f, 1, &f.usdc, 500 * ONE, &f.account)),
        Ok(())
    );
}

#[test]
fn allows_vault_deposit_and_withdraw() {
    let f = setup();
    let dep: Vec<Val> = (f.account.clone(), f.usdc.clone(), 100 * ONE).into_val(&f.e);
    assert_eq!(enforce(&f, ctx(&f.e, &f.vault, "deposit", dep)), Ok(()));
    assert_eq!(
        enforce(&f, transfer_ctx(&f, &f.usdc, &f.vault, 100 * ONE)),
        Ok(())
    );
    let wd: Vec<Val> = (
        f.account.clone(),
        f.usdc.clone(),
        100 * ONE,
        f.account.clone(),
    )
        .into_val(&f.e);
    assert_eq!(enforce(&f, ctx(&f.e, &f.vault, "withdraw", wd)), Ok(()));
}

#[test]
fn allows_escape_into_safe_asset_with_stale_oracles() {
    let f = setup();
    // Two hours later every oracle is stale.
    now(&f.e, T0 + 7_200);
    assert_eq!(
        enforce(
            &f,
            swap_ctx(&f, &f.pyusd, &f.tbill, 1_000 * ONE, 0, &f.account)
        ),
        Ok(())
    );
}

#[test]
fn allows_exit_at_depegged_oracle_price() {
    let f = setup();
    // PYUSD at $0.88 across oracles: selling 1,000 for >= 876 USDC is within 0.5%.
    set_price_all(&f.e, &f.oracles, &f.pyusd, 8_800_000);
    assert_eq!(
        enforce(
            &f,
            swap_ctx(&f, &f.pyusd, &f.usdc, 1_000 * ONE, 876 * ONE, &f.account)
        ),
        Ok(())
    );
}

// ------------------------------------------------------------ rejects

#[test]
fn rejects_transfer_to_stranger() {
    let f = setup();
    let attacker = generate(&f.e);
    expect(
        enforce(&f, transfer_ctx(&f, &f.usdc, &attacker, 10 * ONE)),
        GuardError::DestinationNotAllowed,
    );
}

#[test]
fn rejects_unbacked_transfer_to_pool() {
    let f = setup();
    expect(
        enforce(&f, transfer_ctx(&f, &f.usdc, &f.pool, 10 * ONE)),
        GuardError::TransferNotBacked,
    );
}

#[test]
fn rejects_transfer_larger_than_backing() {
    let f = setup();
    enforce(
        &f,
        swap_ctx(&f, &f.usdc, &f.pyusd, 10 * ONE, 9 * ONE, &f.account),
    )
    .ok();
    expect(
        enforce(&f, transfer_ctx(&f, &f.usdc, &f.pool, 11 * ONE)),
        GuardError::TransferNotBacked,
    );
}

#[test]
fn rejects_swap_to_non_self_recipient() {
    let f = setup();
    let attacker = generate(&f.e);
    expect(
        enforce(
            &f,
            swap_ctx(&f, &f.usdc, &f.pyusd, 10 * ONE, 9 * ONE, &attacker),
        ),
        GuardError::RecipientNotSelf,
    );
}

#[test]
fn rejects_blend_borrow() {
    let f = setup();
    expect(
        enforce(&f, blend_ctx(&f, 4, &f.usdc, 10 * ONE, &f.account)),
        GuardError::FunctionNotAllowed,
    );
}

#[test]
fn rejects_blend_withdraw_to_stranger() {
    let f = setup();
    let attacker = generate(&f.e);
    expect(
        enforce(&f, blend_ctx(&f, 1, &f.usdc, 10 * ONE, &attacker)),
        GuardError::RecipientNotSelf,
    );
}

#[test]
fn rejects_over_slippage() {
    let f = setup();
    // Oracles say 1:1; min_out of 99% is beyond the 0.5% limit.
    expect(
        enforce(
            &f,
            swap_ctx(&f, &f.pyusd, &f.usdc, 1_000 * ONE, 990 * ONE, &f.account),
        ),
        GuardError::SlippageExceeded,
    );
}

#[test]
fn rejects_over_daily_cap() {
    let f = setup();
    let big = 60_000 * ONE;
    assert_eq!(
        enforce(&f, swap_ctx(&f, &f.usdc, &f.tbill, big, big, &f.account)),
        Ok(())
    );
    expect(
        enforce(&f, swap_ctx(&f, &f.usdc, &f.tbill, big, big, &f.account)),
        GuardError::DailyCapExceeded,
    );
    // A day later the window has rolled.
    now(&f.e, T0 + 86_401);
    for o in f.oracles.iter() {
        for t in [&f.usdc, &f.tbill] {
            set_price_one(&f.e, &o, t, ONE);
        }
    }
    assert_eq!(
        enforce(&f, swap_ctx(&f, &f.usdc, &f.tbill, big, big, &f.account)),
        Ok(())
    );
}

#[test]
fn rejects_non_allowed_asset() {
    let f = setup();
    expect(
        enforce(
            &f,
            swap_ctx(
                &f,
                &f.usdc,
                &f.stranger_token,
                10 * ONE,
                10 * ONE,
                &f.account,
            ),
        ),
        GuardError::AssetNotAllowed,
    );
}

#[test]
fn rejects_non_safe_swap_without_quorum() {
    let f = setup();
    now(&f.e, T0 + 7_200);
    // Only two of four oracles are fresh: below the quorum of three.
    set_price_one(&f.e, &f.oracles.get_unchecked(0), &f.usdc, ONE);
    set_price_one(&f.e, &f.oracles.get_unchecked(1), &f.usdc, ONE);
    expect(
        enforce(
            &f,
            swap_ctx(&f, &f.pyusd, &f.usdc, 10 * ONE, 10 * ONE, &f.account),
        ),
        GuardError::OracleQuorumMissing,
    );
}

#[test]
fn rejects_wrong_function_on_pool() {
    let f = setup();
    let args: Vec<Val> = (f.account.clone(), 10 * ONE, 10 * ONE, 0i128).into_val(&f.e);
    expect(
        enforce(&f, ctx(&f.e, &f.pool, "add_liquidity", args)),
        GuardError::FunctionNotAllowed,
    );
}

#[test]
fn rejects_token_approve() {
    let f = setup();
    let args: Vec<Val> = (f.account.clone(), f.pool.clone(), 10 * ONE, 1_000u32).into_val(&f.e);
    expect(
        enforce(&f, ctx(&f.e, &f.usdc, "approve", args)),
        GuardError::FunctionNotAllowed,
    );
}

#[test]
fn rejects_unknown_contract() {
    let f = setup();
    let other = generate(&f.e);
    expect(
        enforce(&f, ctx(&f.e, &other, "anything", Vec::new(&f.e))),
        GuardError::ContractNotAllowed,
    );
}

#[test]
fn rejects_without_signer() {
    let f = setup();
    let c = swap_ctx(&f, &f.usdc, &f.pyusd, ONE, ONE, &f.account);
    let r = f.g.try_enforce(&c, &Vec::new(&f.e), &f.rule, &f.account);
    assert_eq!(
        r.err().and_then(|x| x.ok()),
        Some(soroban_sdk::Error::from_contract_error(
            GuardError::NoSigner as u32
        ))
    );
}

#[test]
fn rejects_malformed_args() {
    let f = setup();
    let args: Vec<Val> = (f.account.clone(),).into_val(&f.e);
    expect(
        enforce(&f, ctx(&f.e, &f.pool, "swap", args)),
        GuardError::MalformedArgs,
    );
}

// ------------------------------------------------------------ oracles & config

#[test]
fn median_ignores_one_lying_oracle() {
    let f = setup();
    // One oracle reports $0.50; the median of four stays near $1.
    set_price_one(&f.e, &f.oracles.get_unchecked(0), &f.pyusd, 5_000_000);
    let (p, n) = f.g.oracle_median(&f.oracles, &f.pyusd, &600);
    assert_eq!(n, 4);
    assert_eq!(p, crate::PRICE_SCALE);
    assert_eq!(
        enforce(
            &f,
            swap_ctx(
                &f,
                &f.pyusd,
                &f.usdc,
                100 * ONE,
                9_960_000 * 100,
                &f.account
            )
        ),
        Ok(())
    );
}

#[test]
fn install_rejects_bad_config() {
    let f = setup();
    let mut p = params(&f.e, &[&f.pool], &[], &[&f.usdc], &f.oracles, &f.tbill);
    // Safe asset not in the allowlist.
    let r = f.g.try_install(&p, &rule(&f.e, 8, &f.pool), &f.account);
    assert!(r.is_err());
    p.allowed_assets.push_back(f.tbill.clone());
    p.min_oracle_quorum = 9;
    assert!(f
        .g
        .try_install(&p, &rule(&f.e, 8, &f.pool), &f.account)
        .is_err());
}

#[test]
fn install_twice_rejected_and_uninstall_clears() {
    let f = setup();
    let p = params(
        &f.e,
        &[&f.pool],
        &[],
        &[&f.usdc, &f.tbill],
        &f.oracles,
        &f.tbill,
    );
    expect(
        match f.g.try_install(&p, &f.rule, &f.account) {
            Ok(_) => Ok(()),
            Err(Ok(e)) => Err(e),
            Err(Err(_)) => Err(soroban_sdk::Error::from_contract_error(0)),
        },
        GuardError::AlreadyInstalled,
    );
    f.g.uninstall(&f.rule, &f.account);
    assert!(f.g.config(&f.account, &f.rule.id).is_none());
    expect(
        enforce(&f, swap_ctx(&f, &f.usdc, &f.tbill, ONE, ONE, &f.account)),
        GuardError::NotInstalled,
    );
}

#[test]
fn emits_event_on_allow() {
    use soroban_sdk::testutils::Events;
    let f = setup();
    enforce(&f, swap_ctx(&f, &f.usdc, &f.tbill, ONE, ONE, &f.account)).ok();
    assert!(!f.e.events().all().events().is_empty());
    let _ = symbol_short!("allow");
}
