import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";

/** ScVal helpers for the argument shapes Par's contracts use. */
export const sv = {
  addr: (a: string): xdr.ScVal => new Address(a).toScVal(),
  i128: (n: bigint): xdr.ScVal => nativeToScVal(n, { type: "i128" }),
  u32: (n: number): xdr.ScVal => xdr.ScVal.scvU32(n),
  u64: (n: bigint | number): xdr.ScVal => nativeToScVal(BigInt(n), { type: "u64" }),
  sym: (s: string): xdr.ScVal => xdr.ScVal.scvSymbol(s),
  str: (s: string): xdr.ScVal => xdr.ScVal.scvString(s),
  bytes: (b: Uint8Array): xdr.ScVal => xdr.ScVal.scvBytes(Buffer.from(b)),
  bool: (b: boolean): xdr.ScVal => xdr.ScVal.scvBool(b),
  vec: (xs: xdr.ScVal[]): xdr.ScVal => xdr.ScVal.scvVec(xs),
  none: (): xdr.ScVal => xdr.ScVal.scvVoid(),
  /** A contracttype enum variant: `Name` or `Name(values...)`. */
  enumv: (name: string, ...values: xdr.ScVal[]): xdr.ScVal => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name), ...values]),
  /**
   * A contracttype struct: a map with symbol keys in sorted order
   * (the host rejects unsorted maps).
   */
  struct: (fields: Record<string, xdr.ScVal>): xdr.ScVal =>
    xdr.ScVal.scvMap(
      Object.keys(fields)
        .sort()
        .map((k) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: fields[k] as xdr.ScVal })),
    ),
  /** SEP-40 `Asset::Stellar(address)`. */
  sep40Stellar: (token: string): xdr.ScVal => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Stellar"), new Address(token).toScVal()]),
};

/** Walks an authorization tree in pre-order (root first), as the host passes contexts to `__check_auth`. */
export function preorder(inv: xdr.SorobanAuthorizedInvocation): { contract: string | null; fn: string | null }[] {
  const out: { contract: string | null; fn: string | null }[] = [];
  const walk = (node: xdr.SorobanAuthorizedInvocation): void => {
    const f = node.function;
    if (f.type === "sorobanAuthorizedFunctionTypeContractFn") {
      const c = f.contractFn;
      out.push({ contract: Address.fromScAddress(c.contractAddress).toString(), fn: c.functionName.toString() });
    } else {
      out.push({ contract: null, fn: null });
    }
    for (const s of node.subInvocations) walk(s);
  };
  walk(inv);
  return out;
}
