SECTIONS
{
  . = 0x40000000;
  .text.caller : { *(.text.caller) }
  . = 0x40100000;
  .text.far : { *(.text.far) }
  /DISCARD/ : { *(.comment) *(.xtensa.info) }
}
