'use client'

import { type ChangeEvent, useId } from 'react'
import type { InputProps } from '../types.ts'
import { inputControl, textVariants } from '../variants.ts'
import { ariaAttributes } from './accessibility.ts'
import { BaseStyle } from './base-style.tsx'
import { toCss } from './style.ts'

const inputModes = {
  default: undefined,
  'email-address': 'email',
  numeric: 'numeric',
  'decimal-pad': 'decimal',
  'phone-pad': 'tel',
  url: 'url',
} as const

export function Input(props: InputProps) {
  const { label, error, onChangeText, secureTextEntry, keyboardType = 'default', multiline } = props
  const id = useId()
  const errorId = `${id}-error`
  const control = {
    ...ariaAttributes(props),
    id,
    className: 'if-box if-input',
    style: toCss(inputControl, error ? { borderColor: '$error' } : {}),
    value: props.value,
    defaultValue: props.defaultValue,
    placeholder: props.placeholder,
    disabled: props.disabled,
    inputMode: inputModes[keyboardType],
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? errorId : undefined,
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      onChangeText?.(event.target.value),
  }
  return (
    <>
      <BaseStyle />
      <div className="if-box if-field" style={toCss({ gap: '$1' }, props)}>
        <label htmlFor={id} className="if-box if-text" style={toCss(textVariants.label)}>
          {label}
        </label>
        {multiline ? (
          <textarea {...control} rows={3} />
        ) : (
          <input {...control} type={secureTextEntry ? 'password' : 'text'} />
        )}
        {error && (
          <span
            id={errorId}
            className="if-box if-text"
            style={toCss(textVariants.caption, { color: '$error' })}
          >
            {error}
          </span>
        )}
      </div>
    </>
  )
}
