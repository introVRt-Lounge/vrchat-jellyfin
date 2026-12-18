/** Share destination for SubtitleModal. */
export type ShareMode = 'vrchat' | 'watchTogether';

/**
 * Initial / reset destination when Share opens.
 * Lounge (vrchat mint on) starts unset so the radio forces a pick.
 * FriendPlay has no radio — default straight to Play Together.
 */
export function resetShareMode(vrchatMint: boolean): ShareMode | null {
  return vrchatMint ? null : 'watchTogether';
}
