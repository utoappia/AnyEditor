/**
 * Form-field /Ff flag bits per ISO 32000-2:2020 §12.7.4.1 + 12.7.5.
 * Bit indices are 1-based per spec (bit 1 is the LSB).
 *
 * Flags split into:
 *   - Common (every field type): bits 1-3
 *   - Button (/FT /Btn): bits 15-17, 26
 *   - Text (/FT /Tx): bits 13-14, 21, 23-26
 *   - Choice (/FT /Ch): bits 18-20, 22-23, 27
 */
export const FORM_FIELD_FLAGS = {
  // Common (Table 227)
  ReadOnly:           1 << 0,   // bit 1
  Required:           1 << 1,   // bit 2
  NoExport:           1 << 2,   // bit 3

  // Button (Table 229)
  NoToggleToOff:      1 << 14,  // bit 15
  Radio:              1 << 15,  // bit 16
  Pushbutton:         1 << 16,  // bit 17
  RadiosInUnison:     1 << 25,  // bit 26

  // Text (Table 231)
  Multiline:          1 << 12,  // bit 13
  Password:           1 << 13,  // bit 14
  FileSelect:         1 << 20,  // bit 21
  DoNotSpellCheck:    1 << 22,  // bit 23
  DoNotScroll:        1 << 23,  // bit 24
  Comb:               1 << 24,  // bit 25
  RichText:           1 << 25,  // bit 26

  // Choice (Table 234)
  Combo:              1 << 17,  // bit 18
  Edit:               1 << 18,  // bit 19
  Sort:               1 << 19,  // bit 20
  MultiSelect:        1 << 21,  // bit 22
  // DoNotSpellCheck shared with Text (bit 23)
  CommitOnSelChange:  1 << 26,  // bit 27
} as const;

export type FormFieldFlagName = keyof typeof FORM_FIELD_FLAGS;
