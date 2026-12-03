// Matches email@example.com, with a top-level domain of at least two characters
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// 3 to 24 letters, numbers or underscores
export const USERNAME_PATTERN = /^\w{3,24}$/;

// Same characters the sign-in API accepts, so every new password can be used to sign in
export const PASSWORD_PATTERN = /^[A-Za-z0-9!@#$%^&*]+$/;
export const PASSWORD_MIN_LENGTH = 8;

// Has at least one character that is not a space
export const NOT_BLANK_PATTERN = /\S/;

// YYYY-MM-DD, what a date input gives
export const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// Up to $9,999,999.99 as typed, with an optional dollar sign and at least one digit
export const MONEY_PATTERN = /^(?=.*\d)\$?\d{0,7}(\.\d{0,2})?$/;
