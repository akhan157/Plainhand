// Chrome accepts up to four 16-bit components. Plainhand uses three.
export function validExtensionVersion(value) {
  return typeof value === 'string' && /^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/.test(value)
    && value !== '0.0.0' && value.split('.').every(part => Number(part) <= 65535);
}
