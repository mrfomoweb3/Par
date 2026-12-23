//! StableSwap invariant for two assets (n = 2), in checked i128 math.
//!
//! `A·n^n·Σx + D = A·D·n^n + D^(n+1) / (n^n·Πx)`
//!
//! Solved with Newton's method using a fixed iteration budget. Every
//! multiplication is checked: an overflow returns `None` rather than wrapping.

pub const N: i128 = 2;
/// Fixed Newton iteration budget. Convergence normally takes < 10 steps.
pub const MAX_ITER: u32 = 64;
pub const BPS: i128 = 10_000;

/// The invariant `D` for balances `(x0, x1)` and amplification `amp`.
pub fn get_d(x0: i128, x1: i128, amp: i128) -> Option<i128> {
    if x0 < 0 || x1 < 0 || amp <= 0 {
        return None;
    }
    let s = x0.checked_add(x1)?;
    if s == 0 {
        return Some(0);
    }
    if x0 == 0 || x1 == 0 {
        return None;
    }
    let ann = amp.checked_mul(N)?;
    let mut d = s;
    for _ in 0..MAX_ITER {
        let mut d_p = d;
        d_p = d_p.checked_mul(d)?.checked_div(x0.checked_mul(N)?)?;
        d_p = d_p.checked_mul(d)?.checked_div(x1.checked_mul(N)?)?;
        let prev = d;
        let num = ann
            .checked_mul(s)?
            .checked_add(d_p.checked_mul(N)?)?
            .checked_mul(d)?;
        let den = ann
            .checked_sub(1)?
            .checked_mul(d)?
            .checked_add((N + 1).checked_mul(d_p)?)?;
        d = num.checked_div(den)?;
        if (d - prev).abs() <= 1 {
            return Some(d);
        }
    }
    None
}

/// Given the new balance `x` of one side and invariant `d`, the balance of the
/// other side that keeps `D` constant.
pub fn get_y(x: i128, d: i128, amp: i128) -> Option<i128> {
    if x <= 0 || d <= 0 || amp <= 0 {
        return None;
    }
    let ann = amp.checked_mul(N)?;
    let mut c = d;
    c = c.checked_mul(d)?.checked_div(x.checked_mul(N)?)?;
    c = c.checked_mul(d)?.checked_div(ann.checked_mul(N)?)?;
    let b = x.checked_add(d.checked_div(ann)?)?;
    let mut y = d;
    for _ in 0..MAX_ITER {
        let prev = y;
        let num = y.checked_mul(y)?.checked_add(c)?;
        let den = y.checked_mul(2)?.checked_add(b)?.checked_sub(d)?;
        if den <= 0 {
            return None;
        }
        y = num.checked_div(den)?;
        if (y - prev).abs() <= 1 {
            return Some(y);
        }
    }
    None
}

/// Output (after fee) and fee for swapping `dx` of side `i` into the other side.
/// `reserves = (x_i, x_j)` ordered with the input side first.
pub fn get_dy(x_i: i128, x_j: i128, dx: i128, amp: i128, fee_bps: i128) -> Option<(i128, i128)> {
    if dx <= 0 || x_i <= 0 || x_j <= 0 {
        return None;
    }
    let d = get_d(x_i, x_j, amp)?;
    let new_x = x_i.checked_add(dx)?;
    let y = get_y(new_x, d, amp)?;
    // -1 rounds in the pool's favour.
    let dy = x_j.checked_sub(y)?.checked_sub(1)?;
    if dy <= 0 {
        return None;
    }
    let fee = dy.checked_mul(fee_bps)?.checked_div(BPS)?;
    Some((dy - fee, fee))
}

#[cfg(test)]
mod test {
    use super::*;
    use proptest::prelude::*;

    const ONE: i128 = 10_000_000; // 7 decimals

    #[test]
    fn balanced_pool_d_equals_sum() {
        let d = get_d(1_000_000 * ONE, 1_000_000 * ONE, 100).unwrap_or(0);
        assert!((d - 2_000_000 * ONE).abs() <= 2);
    }

    #[test]
    fn small_swap_near_one_to_one() {
        let (dy, _) =
            get_dy(1_000_000 * ONE, 1_000_000 * ONE, 1_000 * ONE, 100, 4).unwrap_or((0, 0));
        // 1,000 in, ~999.6 out after a 4 bps fee.
        assert!(dy > 999 * ONE && dy < 1_000 * ONE, "dy={dy}");
    }

    #[test]
    fn skewed_pool_gives_worse_price() {
        let (calm, _) =
            get_dy(1_000_000 * ONE, 1_000_000 * ONE, 10_000 * ONE, 100, 4).unwrap_or((0, 0));
        let (skew, _) =
            get_dy(1_900_000 * ONE, 100_000 * ONE, 10_000 * ONE, 100, 4).unwrap_or((0, 0));
        assert!(skew < calm);
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(512))]

        /// Newton converges for any reasonable balances and A.
        #[test]
        fn d_converges(x0 in 1_000i128..1_000_000_000 * ONE, x1 in 1_000i128..1_000_000_000 * ONE, amp in 1i128..2_000) {
            let ratio = if x0 > x1 { x0 / x1 } else { x1 / x0 };
            prop_assume!(ratio < 10_000);
            let d = get_d(x0, x1, amp);
            prop_assert!(d.is_some());
            let d = d.unwrap_or(0);
            // D lies between 2·sqrt(x0·x1)-ish and the sum.
            prop_assert!(d <= x0 + x1 + 2);
            prop_assert!(d > 0);
        }

        /// A swap never decreases the invariant (fees and rounding favour the pool),
        /// and never returns more than the output reserve.
        #[test]
        fn swap_preserves_invariant(
            x0 in 10_000 * ONE..100_000_000 * ONE,
            x1 in 10_000 * ONE..100_000_000 * ONE,
            dx_frac in 1i128..5_000,
            amp in 10i128..1_000,
            fee in 0i128..100,
        ) {
            let ratio = if x0 > x1 { x0 / x1 } else { x1 / x0 };
            prop_assume!(ratio < 50);
            let dx = x0 * dx_frac / 10_000;
            prop_assume!(dx > 0);
            let d0 = get_d(x0, x1, amp);
            prop_assert!(d0.is_some());
            if let Some((dy, _)) = get_dy(x0, x1, dx, amp, fee) {
                prop_assert!(dy < x1);
                let d1 = get_d(x0 + dx, x1 - dy, amp);
                prop_assert!(d1.is_some());
                prop_assert!(d1.unwrap_or(0) + 1 >= d0.unwrap_or(0));
            }
        }

        /// Round trip i -> j -> i never returns more than was put in.
        #[test]
        fn no_free_round_trip(
            x in 100_000 * ONE..10_000_000 * ONE,
            dx_frac in 1i128..2_000,
            amp in 10i128..1_000,
        ) {
            let dx = x * dx_frac / 10_000;
            if let Some((dy, _)) = get_dy(x, x, dx, amp, 4) {
                if let Some((back, _)) = get_dy(x - dy, x + dx, dy, amp, 4) {
                    prop_assert!(back <= dx);
                }
            }
        }
    }
}
