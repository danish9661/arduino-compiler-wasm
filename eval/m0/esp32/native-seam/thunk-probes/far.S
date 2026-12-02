    .section .text.far,"ax",@progbits
    .globl far_target
    .type far_target,@function
far_target:
    ret
    .size far_target, .-far_target
