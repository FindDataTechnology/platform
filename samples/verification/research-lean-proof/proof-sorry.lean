-- 反例 A：命题是假的，但 sorry 让它照常编过。
-- 这是「Lean 编过 ≠ 证明成立」的核心陷阱：退出码 0，公理闭包里有 sorryAx。
theorem bad_two_plus_two : 2 + 2 = 5 := by sorry

#print axioms bad_two_plus_two
