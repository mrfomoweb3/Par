//! On-chain decision journal. The agent writes one entry per decision.
//! `plan_hash` is the SHA-256 of the full reasoning JSON, which is stored
//! off-chain and served at `uri`, so every decision can be audited.
#![no_std]

use soroban_sdk::{
    contract, contractevent, contractimpl, contracttype, Address, BytesN, Env, String, Symbol, Vec,
};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Entry {
    pub kind: Symbol,
    pub risk_score: u32,
    pub plan_hash: BytesN<32>,
    pub uri: String,
    pub ledger: u32,
    pub timestamp: u64,
}

#[contractevent]
#[derive(Clone, Debug)]
pub struct Recorded {
    #[topic]
    pub account: Address,
    #[topic]
    pub kind: Symbol,
    pub risk_score: u32,
    pub plan_hash: BytesN<32>,
    pub uri: String,
}

#[contracttype]
enum Key {
    Entries(Address),
}

/// Latest entries kept per account.
pub const KEEP: u32 = 50;
const DAY_IN_LEDGERS: u32 = 17_280;
const BUMP: u32 = 30 * DAY_IN_LEDGERS;
const THRESHOLD: u32 = BUMP - DAY_IN_LEDGERS;

#[contract]
pub struct Journal;

#[contractimpl]
impl Journal {
    /// Records a decision for `account`. Requires the account's authorization,
    /// so only the account (or a signer it delegated to) can write.
    pub fn record(
        e: &Env,
        account: Address,
        kind: Symbol,
        risk_score: u32,
        plan_hash: BytesN<32>,
        uri: String,
    ) {
        account.require_auth();
        let key = Key::Entries(account.clone());
        let mut entries: Vec<Entry> = e.storage().persistent().get(&key).unwrap_or(Vec::new(e));
        entries.push_back(Entry {
            kind: kind.clone(),
            risk_score,
            plan_hash: plan_hash.clone(),
            uri: uri.clone(),
            ledger: e.ledger().sequence(),
            timestamp: e.ledger().timestamp(),
        });
        while entries.len() > KEEP {
            entries.pop_front();
        }
        e.storage().persistent().set(&key, &entries);
        e.storage().persistent().extend_ttl(&key, THRESHOLD, BUMP);
        Recorded {
            account,
            kind,
            risk_score,
            plan_hash,
            uri,
        }
        .publish(e);
    }

    /// Latest entries for `account`, oldest first.
    pub fn entries(e: &Env, account: Address) -> Vec<Entry> {
        e.storage()
            .persistent()
            .get(&Key::Entries(account))
            .unwrap_or(Vec::new(e))
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::Address as _;

    #[test]
    fn records_and_bounds() {
        let e = Env::default();
        e.mock_all_auths();
        let id = e.register(Journal, ());
        let j = JournalClient::new(&e, &id);
        let acct = Address::generate(&e);
        let h = BytesN::from_array(&e, &[7u8; 32]);
        for i in 0..(KEEP + 5) {
            j.record(
                &acct,
                &Symbol::new(&e, "exit"),
                &i,
                &h,
                &String::from_str(&e, "https://x/1"),
            );
        }
        let es = j.entries(&acct);
        assert_eq!(es.len(), KEEP);
        assert_eq!(es.first().map(|x| x.risk_score), Some(5));
    }

    #[test]
    fn requires_account_auth() {
        let e = Env::default();
        let id = e.register(Journal, ());
        let j = JournalClient::new(&e, &id);
        let acct = Address::generate(&e);
        let h = BytesN::from_array(&e, &[0u8; 32]);
        assert!(j
            .try_record(
                &acct,
                &Symbol::new(&e, "hold"),
                &1,
                &h,
                &String::from_str(&e, "")
            )
            .is_err());
    }
}
