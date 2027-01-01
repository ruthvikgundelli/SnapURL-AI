import { fireEvent } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { watchNextPress } from './second-press.ts'

// A button that stands for any control the second click can land on.
const target = document.createElement('button')
const clicked = vi.fn()
target.addEventListener('click', () => clicked())

// Both return false when the page cancelled the event.
const press = (detail: number) => fireEvent.mouseDown(target, { detail })
const click = (detail: number) => fireEvent.click(target, { detail })

beforeEach(() => {
  document.body.append(target)
  clicked.mockClear()
})
afterEach(() => {
  // Uses up any listener that the test left waiting.
  press(1)
  click(1)
  target.remove()
})

describe('watchNextPress', () => {
  it('cancels the second press and click of a double click, wherever it lands', () => {
    watchNextPress()

    expect(press(2)).toBe(false)
    expect(click(2)).toBe(false)
    expect(clicked).not.toHaveBeenCalled()
  })

  it('cancels a third click too', () => {
    watchNextPress()
    press(2)
    click(2)

    expect(press(3)).toBe(false)
    expect(click(3)).toBe(false)
    expect(clicked).not.toHaveBeenCalled()
  })

  it('leaves a new click alone, and the double click that it starts', () => {
    watchNextPress()

    for (const detail of [1, 2]) {
      expect(press(detail)).toBe(true)
      expect(click(detail)).toBe(true)
    }
    expect(clicked).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['a new mouse click', 1],
    ['a keyboard click', 0],
  ])('leaves %s alone when the second press was released outside the window', (_name, detail) => {
    watchNextPress()
    press(2) // no click follows

    expect(click(detail)).toBe(true)
    expect(clicked).toHaveBeenCalledTimes(1)
  })

  it('watches one press, even when called twice', () => {
    watchNextPress()
    watchNextPress()
    press(1)

    expect(press(2)).toBe(true)
  })

  it('does nothing until it is called', () => {
    expect(press(2)).toBe(true)
    expect(click(2)).toBe(true)
    expect(clicked).toHaveBeenCalledTimes(1)
  })
})
