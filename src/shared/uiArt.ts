/**
 * W209: the art of the built-in UI kit, one letter a pixel, drawn at 1× by hand. `.` is empty. The letters are roles, so a
 * kit in the asset's palette keeps which one is darker (`basicUiParts`). game-workbench carries the same pictures.
 */
import type { UiPictureKey } from './ui'

export const UI_ART_COLORS = {
  /** outline */
  k: '#1a1423',
  /** shadow of the body */
  s: '#211a2c',
  /** body */
  b: '#2c2438',
  /** dark metal */
  d: '#4a3b52',
  /** metal */
  m: '#7d6272',
  /** light metal */
  l: '#b89a83',
  /** highlight */
  h: '#f0dcb0',
  /** gold */
  g: '#d9a441',
  /** fill, dark */
  r: '#8c2740',
  /** fill */
  f: '#d14a4a',
  /** fill, light */
  F: '#f59a74'
} as const

/** Letters from dark to light: their order holds in any palette. */
export const UI_ART_RAMPS = ['ksbdmlh', 'g', 'rfF'] as const

export const UI_ART: Readonly<Record<UiPictureKey, readonly string[]>> = {
  bubble: [
    '...kkkkkkkkkk...',
    '..klhhhhhhhhlk..',
    '.khhhhhhhhhhhhk.',
    'klhhhhhhhhhhhhlk',
    ...Array<string>(8).fill('khhhhhhhhhhhhhhk'),
    'klhhhhhhhhhhhhlk',
    '.klhhhhhhhhhhlk.',
    '..kllllllllllk..',
    '...kkkkkkkkkk...'
  ],
  'bubble-tail': [
    'hhhhhhhhhhhh',
    'hhhhhhhhhhhh',
    'hhhhhhhhhhhh',
    'lhhhhhhhhhhl',
    'klhhhhhhhhlk',
    '.klhhhhhhlk.',
    '..klhhhhlk..',
    '...klhhlk...',
    '....kllk....',
    '.....kk.....'
  ],
  pointer: [
    'kk......',
    'khkk....',
    'khhgk...',
    'khhggkk.',
    'khhggggk',
    'khhggkk.',
    'khhgk...',
    'khkk....',
    'kk......'
  ],
  window: [
    '.kkkkkkkkkkkkkkkkkkkkkk.',
    'khhhhhkllllllllllkhhhhhk',
    'khgggmkmmmmmmmmmmkhgggmk',
    'khgkgmkkkkkkkkkkkkhgkgmk',
    'khgggmksssssssssskhgggmk',
    'khmmmmkbbbbbbbbbbkhmmmmk',
    'kkkkkkkbbbbbbbbbbkkkkkkk',
    'klmksbbbbbbbbbbbbbbbkmdk',
    'klmksbbbbbbbbbbbbbbbkmdk',
    'klmksbbbbbbbbbbbbbbbkmdk',
    'klmksbbbbbbbbbbbbbbbkmdk',
    'klmksbbbbbbbbbbbbbbbkmdk',
    'klmksbbbbbbbbbbbbbbbkmdk',
    'klmksbbbbbbbbbbbbbbbkmdk',
    'klmksbbbbbbbbbbbbbbbkmdk',
    'klmksbbbbbbbbbbbbbbbkmdk',
    'klmksbbbbbbbbbbbbbbbkmdk',
    'kkkkkkkbbbbbbbbbbkkkkkkk',
    'khhhhhkbbbbbbbbbbkhhhhhk',
    'khgggmkbbbbbbbbbbkhgggmk',
    'khgkgmkkkkkkkkkkkkhgkgmk',
    'khgggmkmmmmmmmmmmkhgggmk',
    'khmmmmkddddddddddkhmmmmk',
    '.kkkkkkkkkkkkkkkkkkkkkk.'
  ],
  dialog: [
    '..kkkkkkkkkkkkkkkkkkkkkkkkkkkk..',
    '.khhhhhhhhhhhhhhhhhhhhhhhhhhhhk.',
    'khhkkkkkkkkkkkkkkkkkkkkkkkkkkhlk',
    'khkgksssssssssssssssssssssskgklk',
    'khkkbbbbbbbbbbbbbbbbbbbbbbbbkklk',
    'khkbbbbbbbbbbbbbbbbbbbbbbbbbbklk',
    'khkbbbbbbbbbbbbbbbbbbbbbbbbbbklk',
    'khkbbbbbbbbbbbbbbbbbbbbbbbbbbklk',
    'khkbbbbbbbbbbbbbbbbbbbbbbbbbbklk',
    'khkbbbbbbbbbbbbbbbbbbbbbbbbbbklk',
    'khkbbbbbbbbbbbbbbbbbbbbbbbbbbklk',
    'khkbbbbbbbbbbbbbbbbbbbbbbbbbbklk',
    'khkbbbbbbbbbbbbbbbbbbbbbbbbbbklk',
    'khkbbbbbbbbbbbbbbbbbbbbbbbbbbklk',
    'khkbbbbbbbbbbbbbbbbbbbbbbbbbbklk',
    'khkbbbbbbbbbbbbbbbbbbbbbbbbbbklk',
    'khkbbbbbbbbbbbbbbbbbbbbbbbbbbklk',
    'khkbbbbbbbbbbbbbbbbbbbbbbbbbbklk',
    'khkbbbbbbbbbbbbbbbbbbbbbbbbbbklk',
    'khkkbbbbbbbbbbbbbbbbbbbbbbbbkklk',
    'khkgkbbbbbbbbbbbbbbbbbbbbbbkgklk',
    'khhkkkkkkkkkkkkkkkkkkkkkkkkkkhlk',
    '.kllllllllllllllllllllllllllllk.',
    '..kkkkkkkkkkkkkkkkkkkkkkkkkkkk..'
  ],
  'bar-frame': [
    '.kkkkkkkkkkkkkkkkkkkkkk.',
    'khkllllllllllllllllllkhk',
    'khkkkkkkkkkkkkkkkkkkkkhk',
    'kgksssssssssssssssssskgk',
    'kgksssssssssssssssssskgk',
    'kgksssssssssssssssssskgk',
    'kgksssssssssssssssssskgk',
    'kgksssssssssssssssssskgk',
    'kgksssssssssssssssssskgk',
    'kgksssssssssssssssssskgk',
    'kgksssssssssssssssssskgk',
    'kgksssssssssssssssssskgk',
    'kmkmmmmmmmmmmmmmmmmmmkmk',
    '.kkkkkkkkkkkkkkkkkkkkkk.'
  ],
  'bar-fill': [
    'FFFFFFFF',
    'Fhhfffff',
    'ffffffff',
    'ffffffff',
    'ffffffff',
    'ffffffff',
    'ffffffff',
    'ffffffff',
    'rrrrrrrr',
    'rrrrrrrr'
  ],
  'button-normal': [
    '.kkkkkkkkkkkkkkkkkkkkkk.',
    'kllllllllllllllllllllllk',
    'klmmmmmmmmmmmmmmmmmmmmmk',
    'klmdmmmmmmmmmmmmmmmmdmmk',
    'klmmmmmmmmmmmmmmmmmmmmmk',
    'klmmmmmmmmmmmmmmmmmmmmmk',
    'klmmmmmmmmmmmmmmmmmmmmmk',
    'klmmmmmmmmmmmmmmmmmmmmmk',
    'klmmmmmmmmmmmmmmmmmmmmmk',
    'klmmmmmmmmmmmmmmmmmmmmmk',
    'klmdmmmmmmmmmmmmmmmmdmmk',
    'klmmmmmmmmmmmmmmmmmmmmmk',
    'kddddddddddddddddddddddk',
    'kddddddddddddddddddddddk',
    'kddddddddddddddddddddddk',
    '.kkkkkkkkkkkkkkkkkkkkkk.'
  ],
  'button-hover': [
    '.kkkkkkkkkkkkkkkkkkkkkk.',
    'khhhhhhhhhhhhhhhhhhhhhhk',
    'khlllllllllllllllllllllk',
    'khlhllllllllllllllllhllk',
    'khlllllllllllllllllllllk',
    'khlllllllllllllllllllllk',
    'khlllllllllllllllllllllk',
    'khlllllllllllllllllllllk',
    'khlllllllllllllllllllllk',
    'khlllllllllllllllllllllk',
    'khlhllllllllllllllllhllk',
    'khlllllllllllllllllllllk',
    'kmmmmmmmmmmmmmmmmmmmmmmk',
    'kggggggggggggggggggggggk',
    'kggggggggggggggggggggggk',
    '.kkkkkkkkkkkkkkkkkkkkkk.'
  ],
  'button-pressed': [
    '........................',
    '.kkkkkkkkkkkkkkkkkkkkkk.',
    'kkkkkkkkkkkkkkkkkkkkkkkk',
    'kddddddddddddddddddddddk',
    'kddkddddddddddddddddkddk',
    'kddddddddddddddddddddddk',
    'kddddddddddddddddddddddk',
    'kddddddddddddddddddddddk',
    'kddddddddddddddddddddddk',
    'kddddddddddddddddddddddk',
    'kddddddddddddddddddddddk',
    'kddkddddddddddddddddkddk',
    'kddddddddddddddddddddddk',
    'kddddddddddddddddddddddk',
    'kddddddddddddddddddddddk',
    '.kkkkkkkkkkkkkkkkkkkkkk.'
  ]
}
