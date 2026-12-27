import { expect, it } from 'vitest'
import { blankImage, paste, pixelAt, setPixel } from '../../src/core/png'
import { splitWeapon } from '../../src/core/weaponless'

it('leaves holes open, keeps the cloth underneath and saves the front hand separately', () => {
  const layers = ['torso', 'weapon', 'hand'].map(id => ({ id, name: id, image: blankImage(5, 1) }))
  const [cloth, weapon, hand] = layers.map(l => l.image)
  for (const x of [0, 2]) setPixel(cloth, x, 0, '#282b4e')
  for (const x of [1, 2, 3, 4]) setPixel(weapon, x, 0, '#dda011')
  setPixel(hand, 3, 0, '#fedcba')
  const picture = blankImage(5, 1)
  for (const layer of layers) paste(picture, layer.image, 0, 0)
  const split = splitWeapon(layers, picture, 'weapon')!
  expect(split.holes).toEqual({ 1: '#282b4e' })
  expect(split.colors).toEqual(['#282b4e', '#fedcba'])
  expect(split.hand).toEqual(hand)
  expect([0, 1, 2, 3, 4].map(x => pixelAt(split.body, x, 0))).toEqual(['#282b4e', null, '#282b4e', '#fedcba', null])
  expect(splitWeapon(layers.slice(0, 2), picture, 'weapon')).toBeNull()
  expect(splitWeapon(layers, picture, 'missing')).toBeNull()
})
