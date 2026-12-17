import type { FormEvent } from 'react';

// Keep the field constraints, but show one message in Mimo's own form.
export function fieldError(event: FormEvent<HTMLFormElement>, show: (text: string) => void) {
  if (!(event.target instanceof HTMLInputElement)) return;
  event.preventDefault();
  const input = event.target;
  // Querying :invalid inside the invalid event can trigger validation again.
  const first = input.form && Array.from(input.form.elements).find(field =>
    field instanceof HTMLInputElement && field.willValidate && !field.validity.valid);
  if (first && first !== input) return;
  const { type, min, max, validity } = input;
  show(validity.customError ? input.validationMessage
    : type === 'number' && min && max ? '请输入 ' + min + ' 到 ' + max + ' 之间的整数。'
    : input.closest('.time-field') ? '请填写有效时间，例如 08:30。'
    : '请填写' + (input.getAttribute('aria-label') || input.labels?.[0]?.firstChild?.textContent?.trim() || '此项') + '。');
  input.focus();
}
