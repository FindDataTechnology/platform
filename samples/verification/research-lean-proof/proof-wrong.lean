-- 反例 B：命题是假的，且老老实实去证 —— 内核直接报错，构建不通过。
theorem wrong_two_plus_two : 2 + 2 = 5 := by decide
#print axioms wrong_two_plus_two
