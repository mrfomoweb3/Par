/**
 * Contract error codes → plain-English messages for the dashboard.
 * Codes must match `contracts/guard-policy/src/lib.rs` (GuardError) and
 * OpenZeppelin stellar-accounts 0.8.0 (SmartAccountError).
 */

export interface DecodedError {
  code: number;
  name: string;
  source: "GuardPolicy" | "SmartAccount" | "StablePool" | "YieldVault" | "Unknown";
  message: string;
}

export const GUARD_ERRORS: Record<number, { name: string; message: string }> = {
  4101: { name: "DestinationNotAllowed", message: "Blocked by GuardPolicy: tokens can only go to an approved pool or yield contract." },
  4102: { name: "FunctionNotAllowed", message: "Blocked by GuardPolicy: the agent may only swap, supply or withdraw. Borrowing and approvals are never allowed." },
  4103: { name: "RecipientNotSelf", message: "Blocked by GuardPolicy: every recipient must be your own account." },
  4104: { name: "SlippageExceeded", message: "Blocked by GuardPolicy: the trade would lose more than your max-loss setting versus the oracle price." },
  4105: { name: "DailyCapExceeded", message: "Blocked by GuardPolicy: this would move more than your daily limit." },
  4106: { name: "AssetNotAllowed", message: "Blocked by GuardPolicy: that asset is not on your allowed list." },
  4107: { name: "OracleQuorumMissing", message: "Blocked by GuardPolicy: not enough fresh oracle prices, so only an exit into the safe asset is allowed." },
  4108: { name: "ContractNotAllowed", message: "Blocked by GuardPolicy: the agent may not call that contract." },
  4109: { name: "TransferNotBacked", message: "Blocked by GuardPolicy: a token transfer must be part of an approved swap or supply." },
  4110: { name: "NoSigner", message: "Blocked by GuardPolicy: no authorised signer." },
  4111: { name: "NotInstalled", message: "GuardPolicy is not installed for this rule." },
  4112: { name: "AlreadyInstalled", message: "GuardPolicy is already installed for this rule." },
  4113: { name: "InvalidConfig", message: "GuardPolicy settings are invalid." },
  4114: { name: "MalformedArgs", message: "Blocked by GuardPolicy: the call's arguments could not be read." },
};

export const SMART_ACCOUNT_ERRORS: Record<number, { name: string; message: string }> = {
  3000: { name: "ContextRuleNotFound", message: "The agent's permission was not found: it has been revoked." },
  3002: { name: "UnvalidatedContext", message: "Your account refused the call: the agent's permission is revoked, expired, or does not cover this action." },
  3003: { name: "ExternalVerificationFailed", message: "Signature check failed." },
  3004: { name: "NoSignersAndPolicies", message: "Rule has no signers or policies." },
  3005: { name: "PastValidUntil", message: "Expiry is in the past." },
  3006: { name: "SignerNotFound", message: "Signer not found." },
  3011: { name: "TooManyPolicies", message: "Too many policies on one rule (max 5)." },
  3010: { name: "TooManySigners", message: "Too many signers on one rule (max 15)." },
  3016: { name: "UnauthorizedSigner", message: "That key is not allowed to sign for this account." },
};

export const POOL_ERRORS: Record<number, { name: string; message: string }> = {
  4: { name: "SlippageExceeded", message: "Pool price moved past the minimum output." },
  7: { name: "InsufficientLiquidity", message: "Pool cannot fill this size." },
};

export const VAULT_ERRORS: Record<number, { name: string; message: string }> = {
  5: { name: "InsufficientLiquidity", message: "Yield reserve has too little free liquidity: withdrawals are failing (bank run)." },
};

/**
 * Decodes the most specific contract error in a diagnostic string such as
 * `Error(Contract, #4101)`. GuardPolicy and account codes win over the
 * generic host `Error(Context, InvalidAction)` that wraps them.
 */
export function decodeContractError(text: string): DecodedError | null {
  // Host text form `Error(Contract, #4101)` and stellar-sdk 17 JSON form `"contract":4101`.
  const codes = [
    ...[...text.matchAll(/Error\(Contract, #(\d+)\)/g)].map((m) => Number(m[1])),
    ...[...text.matchAll(/"contract":(\d+)\}/g)].map((m) => Number(m[1])),
  ];
  const pick =
    codes.find((c) => c in GUARD_ERRORS) ??
    codes.find((c) => c in SMART_ACCOUNT_ERRORS) ??
    codes[0];
  if (pick === undefined) {
    if (/InvalidAction|invalid_action|Auth/.test(text)) {
      return { code: 0, name: "AuthFailed", source: "Unknown", message: "Your account refused to authorise this call." };
    }
    return null;
  }
  const g = GUARD_ERRORS[pick];
  if (g) return { code: pick, source: "GuardPolicy", ...g };
  const s = SMART_ACCOUNT_ERRORS[pick];
  if (s) return { code: pick, source: "SmartAccount", ...s };
  const p = POOL_ERRORS[pick];
  if (p) return { code: pick, source: "StablePool", ...p };
  return { code: pick, name: `Error${pick}`, source: "Unknown", message: `Contract error #${pick}.` };
}
