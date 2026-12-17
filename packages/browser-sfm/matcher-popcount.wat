(module
  (memory (export "memory") 1)

  ;; Neighbors are two packed u32s sorted by (Hamming distance, index). The
  ;; caller initializes both entries to UINT32_MAX before each search.
  (func $insert (param $pair i32) (param $candidate i32)
    (local $best i32)
    (local.set $best (i32.load (local.get $pair)))
    (if (i32.lt_u (local.get $candidate) (local.get $best))
      (then
        (i32.store offset=4 (local.get $pair) (local.get $best))
        (i32.store (local.get $pair) (local.get $candidate)))
      (else
        (if (i32.lt_u (local.get $candidate) (i32.load offset=4 (local.get $pair)))
          (then (i32.store offset=4 (local.get $pair) (local.get $candidate)))))))

  ;; Memory layout: A descriptors, B descriptors, A top pairs, B top pairs.
  (func (export "neighbors") (param $countA i32) (param $countB i32)
    (local $startB i32) (local $pairsA i32) (local $pairsB i32)
    (local $indexA i32) (local $indexB i32)
    (local $ptrA i32) (local $ptrB i32) (local $pairA i32)
    (local $a0 i64) (local $a1 i64) (local $a2 i64) (local $a3 i64)
    (local $distance i32)
    (local.set $startB (i32.shl (local.get $countA) (i32.const 5)))
    (local.set $pairsA
      (i32.add (local.get $startB) (i32.shl (local.get $countB) (i32.const 5))))
    (local.set $pairsB
      (i32.add (local.get $pairsA) (i32.shl (local.get $countA) (i32.const 3))))
    (loop $rows
      (local.set $ptrA (i32.shl (local.get $indexA) (i32.const 5)))
      (local.set $a0 (i64.load (local.get $ptrA)))
      (local.set $a1 (i64.load offset=8 (local.get $ptrA)))
      (local.set $a2 (i64.load offset=16 (local.get $ptrA)))
      (local.set $a3 (i64.load offset=24 (local.get $ptrA)))
      (local.set $pairA
        (i32.add (local.get $pairsA) (i32.shl (local.get $indexA) (i32.const 3))))
      (local.set $indexB (i32.const 0))
      (local.set $ptrB (local.get $startB))
      (loop $columns
        (local.set $distance
          (i32.shl
            (i32.wrap_i64
              (i64.add
                (i64.add
                  (i64.popcnt (i64.xor (local.get $a0) (i64.load (local.get $ptrB))))
                  (i64.popcnt (i64.xor (local.get $a1) (i64.load offset=8 (local.get $ptrB)))))
                (i64.add
                  (i64.popcnt (i64.xor (local.get $a2) (i64.load offset=16 (local.get $ptrB))))
                  (i64.popcnt (i64.xor (local.get $a3) (i64.load offset=24 (local.get $ptrB)))))))
            (i32.const 23)))
        (call $insert (local.get $pairA) (i32.or (local.get $distance) (local.get $indexB)))
        (call $insert
          (i32.add (local.get $pairsB) (i32.shl (local.get $indexB) (i32.const 3)))
          (i32.or (local.get $distance) (local.get $indexA)))
        (local.set $ptrB (i32.add (local.get $ptrB) (i32.const 32)))
        (local.set $indexB (i32.add (local.get $indexB) (i32.const 1)))
        (br_if $columns (i32.lt_u (local.get $indexB) (local.get $countB))))
      (local.set $indexA (i32.add (local.get $indexA) (i32.const 1)))
      (br_if $rows (i32.lt_u (local.get $indexA) (local.get $countA))))))
