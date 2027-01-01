// For a button whose click changes the layout, so that the second click of a double click can land on
// something else. That click must not take the focus or use another control. Call watchNextPress on the
// button's mousedown. Each listener handles one event. A detail above 1 means that the event continues
// the click that began on the button.
const once = { capture: true, once: true }
const ignoreClick = (click: MouseEvent) => {
  if (click.detail < 2) return
  click.preventDefault()
  click.stopPropagation()
}
const ignoreSecondPress = (press: MouseEvent) => {
  if (press.detail < 2) return
  press.preventDefault()
  document.addEventListener('click', ignoreClick, once)
  watchNextPress() // for a third click
}
export const watchNextPress = () => document.addEventListener('mousedown', ignoreSecondPress, once)
