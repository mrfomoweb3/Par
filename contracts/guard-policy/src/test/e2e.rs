//! End-to-end in a sandbox `Env`: an OpenZeppelin smart account with an
//! ed25519 agent signer, real signed authorization entries (no auth mocking
//! for the agent's calls), GuardPolicy installed on the agent's rules.
//!
//! This is also the §3.1 spike: it proves which auth contexts reach the
//! account's `__check_auth` when the agent calls `pool.swap` — the root
//! `swap` **and** the `token.transfer(account → pool)` sub-invocation, in
//! that order — and therefore which context rules the account needs.

use ed25519_dalek::{Signer as _, SigningKey};
use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractimpl,
    crypto::Hash,
    map,
    testutils::Ledger,
    token::{StellarAssetClient, TokenClient},
    vec,
    xdr::{
        Hash as XdrHash, HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs,
        Limits, ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials, VecM, WriteXdr,
    },
    Address, Bytes, BytesN, Env, IntoVal, Map, String, Symbol, TryFromVal, Val, Vec,
};
use stellar_accounts::{
    smart_account::{
        do_check_auth, AuthDigestPreimage, AuthPayload, ContextRule, ContextRuleType, Signer,
        SmartAccount, SmartAccountClient, SmartAccountError,
    },
    verifiers::{ed25519, Verifier},
};

use super::*;
use crate::{GuardError, GuardPolicy};
use par_journal::{Journal, JournalClient};
use par_stable_pool::{StablePool, StablePoolClient};

// ------------------------------------------------------------ test contracts

#[contract]
struct ParAccount;

#[contractimpl]
impl CustomAccountInterface for ParAccount {
    type Error = SmartAccountError;
    type Signature = AuthPayload;

    fn __check_auth(
        e: Env,
        signature_payload: Hash<32>,
        signatures: AuthPayload,
        auth_contexts: Vec<Context>,
    ) -> Result<(), Self::Error> {
        // Record the contexts so the spike test can assert on them.
        let mut seen: Vec<Symbol> = Vec::new(&e);
        for c in auth_contexts.iter() {
            if let Context::Contract(cc) = c {
                seen.push_back(cc.fn_name);
            }
        }
        e.storage().instance().set(&Symbol::new(&e, "seen"), &seen);
        do_check_auth(&e, &signature_payload, &signatures, &auth_contexts)
    }
}

#[contractimpl(contracttrait)]
impl SmartAccount for ParAccount {}

#[contract]
struct Ed25519Verifier;

#[contractimpl]
impl Verifier for Ed25519Verifier {
    type KeyData = BytesN<32>;
    type SigData = BytesN<64>;

    fn verify(e: &Env, hash: Bytes, key_data: BytesN<32>, sig_data: BytesN<64>) -> bool {
        ed25519::verify(e, &hash, &key_data, &sig_data)
    }

    fn canonicalize_key(e: &Env, key_data: BytesN<32>) -> Bytes {
        ed25519::canonicalize_key(e, &key_data)
    }

    fn batch_canonicalize_key(e: &Env, key_data: Vec<BytesN<32>>) -> Vec<Bytes> {
        ed25519::batch_canonicalize_key(e, &key_data)
    }
}

// ------------------------------------------------------------ auth helpers

const AGENT_SECRET: [u8; 32] = [
    11, 22, 33, 44, 55, 66, 77, 88, 99, 110, 121, 132, 143, 154, 165, 176, 187, 198, 209, 220, 231,
    242, 253, 8, 19, 30, 41, 52, 63, 74, 85, 96,
];
const SIG_EXPIRY: u32 = 1_000;

fn scv<T: IntoVal<Env, Val>>(e: &Env, v: T) -> ScVal {
    ScVal::try_from_val(e, &v.into_val(e)).unwrap_or(ScVal::Void)
}

fn invocation(
    contract: &Address,
    f: &str,
    args: std::vec::Vec<ScVal>,
    subs: std::vec::Vec<SorobanAuthorizedInvocation>,
) -> SorobanAuthorizedInvocation {
    SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: contract.into(),
            function_name: f.try_into().unwrap_or_default(),
            args: args.try_into().unwrap_or_default(),
        }),
        sub_invocations: subs.try_into().unwrap_or_default(),
    }
}

fn payload(e: &Env, nonce: i64, inv: &SorobanAuthorizedInvocation) -> BytesN<32> {
    let pre = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
        network_id: XdrHash(e.ledger().get().network_id),
        nonce,
        signature_expiration_ledger: SIG_EXPIRY,
        invocation: inv.clone(),
    });
    let xdr = pre.to_xdr(Limits::none()).unwrap_or_default();
    e.crypto().sha256(&Bytes::from_slice(e, &xdr)).to_bytes()
}

/// The auth entry the agent produces: signs the AuthDigestPreimage digest
/// with its ed25519 key for the given per-context rule ids.
fn agent_entry(
    e: &Env,
    account: &Address,
    signer: &Signer,
    key: &SigningKey,
    nonce: i64,
    rule_ids: Vec<u32>,
    inv: SorobanAuthorizedInvocation,
) -> SorobanAuthorizationEntry {
    let pre = AuthDigestPreimage {
        account: account.clone(),
        signature_payload: payload(e, nonce, &inv),
        context_rule_ids: rule_ids.clone(),
    };
    let digest = pre.digest(e);
    let sig = Bytes::from_array(e, &key.sign(&digest.to_array()).to_bytes());
    let ap = AuthPayload {
        signers: map![e, (signer.clone(), sig)],
        context_rule_ids: rule_ids,
    };
    SorobanAuthorizationEntry {
        credentials: SorobanCredentials::Address(SorobanAddressCredentials {
            address: account.into(),
            nonce,
            signature_expiration_ledger: SIG_EXPIRY,
            signature: scv(e, ap),
        }),
        root_invocation: inv,
    }
}

// ------------------------------------------------------------ fixture

struct W {
    e: Env,
    account: Address,
    signer: Signer,
    key: SigningKey,
    pool: Address,
    journal: Address,
    pyusd: Address,
    usdc: Address,
    pool_rule: u32,
    pyusd_rule: u32,
    usdc_rule: u32,
    journal_rule: u32,
}

fn world() -> W {
    let e = Env::default();
    e.mock_all_auths();
    e.ledger().set_sequence_number(100);
    now(&e, T0);
    let admin = generate(&e);

    let usdc = e
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    let pyusd = e
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    let tbill = e
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    let os = oracles(&e, &admin, 4);
    for t in [&usdc, &pyusd, &tbill] {
        set_price_all(&e, &os, t, ONE);
    }

    let pool = e.register(
        StablePool,
        (admin.clone(), pyusd.clone(), usdc.clone(), 200u32, 4u32),
    );
    let lp = generate(&e);
    StellarAssetClient::new(&e, &pyusd).mint(&lp, &(1_000_000 * ONE));
    StellarAssetClient::new(&e, &usdc).mint(&lp, &(1_000_000 * ONE));
    StablePoolClient::new(&e, &pool).add_liquidity(&lp, &(1_000_000 * ONE), &(1_000_000 * ONE), &0);

    let journal = e.register(Journal, ());
    let guard = e.register(GuardPolicy, ());
    let verifier = e.register(Ed25519Verifier, ());
    let key = SigningKey::from_bytes(&AGENT_SECRET);
    let signer = Signer::External(
        verifier,
        Bytes::from_array(&e, key.verifying_key().as_bytes()),
    );

    let account = e.register(ParAccount, ());
    let sa = SmartAccountClient::new(&e, &account);
    StellarAssetClient::new(&e, &pyusd).mint(&account, &(10_000 * ONE));

    // Owner rule: a separate owner key (stands in for the passkey).
    let owner = generate(&e);
    sa.add_context_rule(
        &ContextRuleType::Default,
        &String::from_str(&e, "owner"),
        &None,
        &vec![&e, Signer::Delegated(owner)],
        &Map::new(&e),
    );

    let p = params(&e, &[&pool], &[], &[&usdc, &pyusd, &tbill], &os, &tbill);
    let valid_until = Some(100 + 30 * 17_280);
    let mut rules = std::vec::Vec::new();
    for (name, target) in [
        ("agent:pool", &pool),
        ("agent:pyusd", &pyusd),
        ("agent:usdc", &usdc),
    ] {
        let mut pol: Map<Address, Val> = Map::new(&e);
        pol.set(guard.clone(), p.clone().into_val(&e));
        let r = sa.add_context_rule(
            &ContextRuleType::CallContract(target.clone()),
            &String::from_str(&e, name),
            &valid_until,
            &vec![&e, signer.clone()],
            &pol,
        );
        rules.push(r.id);
    }
    let jr = sa.add_context_rule(
        &ContextRuleType::CallContract(journal.clone()),
        &String::from_str(&e, "agent:journal"),
        &valid_until,
        &vec![&e, signer.clone()],
        &Map::new(&e),
    );

    W {
        e,
        account,
        signer,
        key,
        pool,
        journal,
        pyusd,
        usdc,
        pool_rule: rules[0],
        pyusd_rule: rules[1],
        usdc_rule: rules[2],
        journal_rule: jr.id,
    }
}

fn swap_invocation(w: &W, amt: i128, min_out: i128, to: &Address) -> SorobanAuthorizedInvocation {
    let e = &w.e;
    let transfer = invocation(
        &w.pyusd,
        "transfer",
        std::vec![
            scv(e, w.account.clone()),
            scv(e, w.pool.clone()),
            scv(e, amt)
        ],
        std::vec![],
    );
    invocation(
        &w.pool,
        "swap",
        std::vec![
            scv(e, w.account.clone()),
            scv(e, w.pyusd.clone()),
            scv(e, w.usdc.clone()),
            scv(e, amt),
            scv(e, min_out),
            scv(e, to.clone()),
        ],
        std::vec![transfer],
    )
}

// ------------------------------------------------------------ tests

/// §3.1 spike + happy path: the agent swap passes with exactly two contexts
/// (root swap, then the token transfer), each matched to its own rule.
#[test]
fn agent_swap_passes_and_contexts_are_root_then_transfer() {
    let w = world();
    let e = &w.e;
    let amt = 1_000 * ONE;
    let pool = StablePoolClient::new(e, &w.pool);
    let quote = pool.get_dy(&w.pyusd, &w.usdc, &amt);
    let inv = swap_invocation(&w, amt, quote, &w.account);
    e.set_auths(&[agent_entry(
        e,
        &w.account,
        &w.signer,
        &w.key,
        1,
        vec![e, w.pool_rule, w.pyusd_rule],
        inv,
    )]);

    let out = pool.swap(&w.account, &w.pyusd, &w.usdc, &amt, &quote, &w.account);
    assert_eq!(out, quote);
    assert_eq!(TokenClient::new(e, &w.usdc).balance(&w.account), out);

    let seen: Vec<Symbol> = e.as_contract(&w.account, || {
        e.storage()
            .instance()
            .get(&Symbol::new(e, "seen"))
            .unwrap_or(Vec::new(e))
    });
    assert_eq!(
        seen,
        vec![e, Symbol::new(e, "swap"), Symbol::new(e, "transfer")]
    );
}

/// The drain: the agent key signs `token.transfer(account → attacker)`.
/// The account's own rules match it, and GuardPolicy rejects it.
#[test]
fn agent_drain_fails_with_destination_not_allowed() {
    let w = world();
    let e = &w.e;
    let attacker = generate(e);
    let amt = 10_000 * ONE;
    let inv = invocation(
        &w.pyusd,
        "transfer",
        std::vec![
            scv(e, w.account.clone()),
            scv(e, attacker.clone()),
            scv(e, amt)
        ],
        std::vec![],
    );
    e.set_auths(&[agent_entry(
        e,
        &w.account,
        &w.signer,
        &w.key,
        2,
        vec![e, w.pyusd_rule],
        inv,
    )]);
    let r = TokenClient::new(e, &w.pyusd).try_transfer(&w.account, &attacker, &amt);
    assert!(r.is_err());
    // Through the native token contract the caller sees the host's generic
    // auth failure; the GuardPolicy code (#4101) is in the diagnostic events
    // (asserted exactly by `agent_drain_panics_with_code_4101`).
    assert_eq!(
        r.err().and_then(|x| x.ok()),
        Some(soroban_sdk::Error::from_type_and_code(
            soroban_sdk::xdr::ScErrorType::Context,
            soroban_sdk::xdr::ScErrorCode::InvalidAction
        ))
    );
    let _ = GuardError::DestinationNotAllowed;
    assert_eq!(TokenClient::new(e, &w.pyusd).balance(&attacker), 0);
    assert_eq!(
        TokenClient::new(e, &w.pyusd).balance(&w.account),
        10_000 * ONE
    );
}

/// Same drain, asserting the exact GuardPolicy error code surfaces.
#[test]
#[should_panic(expected = "Error(Contract, #4101)")]
fn agent_drain_panics_with_code_4101() {
    let w = world();
    let e = &w.e;
    let attacker = generate(e);
    let inv = invocation(
        &w.pyusd,
        "transfer",
        std::vec![
            scv(e, w.account.clone()),
            scv(e, attacker.clone()),
            scv(e, ONE)
        ],
        std::vec![],
    );
    e.set_auths(&[agent_entry(
        e,
        &w.account,
        &w.signer,
        &w.key,
        3,
        vec![e, w.pyusd_rule],
        inv,
    )]);
    TokenClient::new(e, &w.pyusd).transfer(&w.account, &attacker, &ONE);
}

/// Swap with `to = attacker`.
#[test]
#[should_panic(expected = "Error(Contract, #4103)")]
fn agent_swap_to_attacker_rejected() {
    let w = world();
    let e = &w.e;
    let attacker = generate(e);
    let amt = 100 * ONE;
    let pool = StablePoolClient::new(e, &w.pool);
    let quote = pool.get_dy(&w.pyusd, &w.usdc, &amt);
    let inv = swap_invocation(&w, amt, quote, &attacker);
    e.set_auths(&[agent_entry(
        e,
        &w.account,
        &w.signer,
        &w.key,
        4,
        vec![e, w.pool_rule, w.pyusd_rule],
        inv,
    )]);
    pool.swap(&w.account, &w.pyusd, &w.usdc, &amt, &quote, &attacker);
}

/// After `valid_until`, the account refuses the agent's rule outright.
#[test]
#[should_panic(expected = "Error(Contract, #3002)")]
fn expired_agent_rule_rejected() {
    let w = world();
    let e = &w.e;
    e.ledger().set_sequence_number(100 + 30 * 17_280 + 1);
    let amt = 100 * ONE;
    let pool = StablePoolClient::new(e, &w.pool);
    let quote = pool.get_dy(&w.pyusd, &w.usdc, &amt);
    let inv = swap_invocation(&w, amt, quote, &w.account);
    e.set_auths(&[agent_entry(
        e,
        &w.account,
        &w.signer,
        &w.key,
        5,
        vec![e, w.pool_rule, w.pyusd_rule],
        inv,
    )]);
    pool.swap(&w.account, &w.pyusd, &w.usdc, &amt, &quote, &w.account);
}

/// Using the USDC rule for the PYUSD transfer context is refused by the account.
#[test]
#[should_panic(expected = "Error(Contract, #3002)")]
fn wrong_rule_for_context_rejected() {
    let w = world();
    let e = &w.e;
    let amt = 100 * ONE;
    let pool = StablePoolClient::new(e, &w.pool);
    let quote = pool.get_dy(&w.pyusd, &w.usdc, &amt);
    let inv = swap_invocation(&w, amt, quote, &w.account);
    e.set_auths(&[agent_entry(
        e,
        &w.account,
        &w.signer,
        &w.key,
        6,
        vec![e, w.pool_rule, w.usdc_rule],
        inv,
    )]);
    pool.swap(&w.account, &w.pyusd, &w.usdc, &amt, &quote, &w.account);
}

/// The agent writes a journal entry under its journal rule.
#[test]
fn agent_writes_journal() {
    let w = world();
    let e = &w.e;
    let h = BytesN::from_array(e, &[9u8; 32]);
    let kind = Symbol::new(e, "exit");
    let uri = String::from_str(e, "https://par.example/plans/1");
    let inv = invocation(
        &w.journal,
        "record",
        std::vec![
            scv(e, w.account.clone()),
            scv(e, kind.clone()),
            scv(e, 82u32),
            scv(e, h.clone()),
            scv(e, uri.clone())
        ],
        std::vec![],
    );
    e.set_auths(&[agent_entry(
        e,
        &w.account,
        &w.signer,
        &w.key,
        7,
        vec![e, w.journal_rule],
        inv,
    )]);
    let j = JournalClient::new(e, &w.journal);
    j.record(&w.account, &kind, &82, &h, &uri);
    assert_eq!(j.entries(&w.account).len(), 1);
}

/// A key that is not the agent's cannot use the agent's rules.
#[test]
fn stranger_key_rejected() {
    let w = world();
    let e = &w.e;
    let bad = SigningKey::from_bytes(&[1u8; 32]);
    let amt = 100 * ONE;
    let pool = StablePoolClient::new(e, &w.pool);
    let quote = pool.get_dy(&w.pyusd, &w.usdc, &amt);
    let inv = swap_invocation(&w, amt, quote, &w.account);
    // Signs with the wrong key but claims the agent's signer.
    e.set_auths(&[agent_entry(
        e,
        &w.account,
        &w.signer,
        &bad,
        8,
        vec![e, w.pool_rule, w.pyusd_rule],
        inv,
    )]);
    assert!(pool
        .try_swap(&w.account, &w.pyusd, &w.usdc, &amt, &quote, &w.account)
        .is_err());
}

#[allow(dead_code)]
fn _unused(_: VecM<u8>) {}
