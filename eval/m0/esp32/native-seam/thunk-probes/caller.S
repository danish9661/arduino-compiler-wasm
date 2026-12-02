    .section .text.caller,"ax",@progbits
    .globl caller
    .type caller,@function
caller:
    call8 far_target
    ret
    .size caller, .-caller
