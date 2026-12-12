import { Android, iOS, type HybridObject } from 'nitro-core'

export * from '#nitro/Haptics'

/**
 * EchoMail's haptic language (see the design canvas, Haptic language board).
 * Effects: tick, tick2 (right lane 1 and 2), low, low2 (left lane 1 and 2), back (to the short lane),
 * deactivate (pulled back under the line), confirm, reject, longpress, thud, toggleOn, toggleOff.
 */
@iOS({ language: 'swift', implementation: { className: 'HybridHaptics' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridHaptics' } })
export declare class Haptics extends HybridObject {
  public constructor()
  play(effect: string): void
}
