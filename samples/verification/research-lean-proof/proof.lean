-- 科研方向样板：只用 Lean 4 核心库（不依赖 Mathlib），命题可被独立内核复核。
-- 判据不是「lean 退出码为 0」，而是「每条命题的公理闭包干净」——见 check.mjs。

theorem add_zero_right (n : Nat) : n + 0 = n := Nat.add_zero n

theorem and_self_imp (p : Prop) : p ∧ p → p := fun h => h.1

theorem two_plus_two : 2 + 2 = 4 := by decide

#print axioms add_zero_right
#print axioms and_self_imp
#print axioms two_plus_two
