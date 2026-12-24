/** What Chrome, Firefox and Safari call a request that got no answer at all. */
const NO_ANSWER = /^(failed to fetch|networkerror\b.*|load failed)$/i;

/** An error in words that say what is wrong, not which browser call failed. */
export function plainError(message: string): string {
  return NO_ANSWER.test(message.trim()) ? "The simulator does not answer." : message;
}
