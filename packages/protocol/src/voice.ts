import { z } from 'zod';

/**
 * Glas u online sobi (WebRTC, telefon ↔ telefon). Server samo prenosi poruke za spajanje
 * (offer / answer / ICE) i to samo između igrača koji su u istoj grupi; zvuk ide direktno
 * (ili preko TURN releja kad direktna veza ne prolazi). Glas se nikad ne snima.
 *
 * Poseban kanal Colyseus sobe (`VOICE_MESSAGE`), pa se poruke meča i PROTOCOL_VERSION ne mijenjaju.
 *
 * Tok:
 *   server → svi: state (s kim smiješ pričati, ko je uključio glas, ICE serveri)
 *   klijent: voice { on } → (muted) → signal { to } ...
 *   par (A, B), oba uključena: offer šalje onaj sa manjim playerId (`voiceOfferer`)
 */
export const VOICE_MESSAGE = 'voice';

const Id = z.string().min(1).max(64);

export const IceServerSchema = z.object({
  urls: z.union([z.string().max(200), z.array(z.string().max(200)).max(8)]),
  username: z.string().max(200).optional(),
  credential: z.string().max(200).optional(),
});
export type IceServer = z.infer<typeof IceServerSchema>;

export const VoiceSignalSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('offer'), sdp: z.string().min(1).max(20_000) }),
  z.object({ kind: z.literal('answer'), sdp: z.string().min(1).max(20_000) }),
  z.object({ kind: z.literal('ice'), candidate: z.string().max(2_000), sdpMid: z.string().max(64).nullable(), sdpMLineIndex: z.number().int().min(0).max(64).nullable() }),
]);
export type VoiceSignal = z.infer<typeof VoiceSignalSchema>;

export const VoiceClientMessageSchema = z.discriminatedUnion('t', [
  /** uključi / isključi glas (uključen = šalje i prima zvuk) */
  z.object({ t: z.literal('voice'), on: z.boolean() }),
  /** mikrofon utišan (i dalje sluša ostale) */
  z.object({ t: z.literal('muted'), muted: z.boolean() }),
  z.object({ t: z.literal('signal'), to: Id, signal: VoiceSignalSchema }),
]);
export type VoiceClientMessage = z.infer<typeof VoiceClientMessageSchema>;

export const VoicePeerSchema = z.object({ playerId: Id, on: z.boolean(), muted: z.boolean() });
export type VoicePeer = z.infer<typeof VoicePeerSchema>;

export const VoiceHostMessageSchema = z.discriminatedUnion('t', [
  /** `peers` = igrači u sobi sa kojima dijeliš grupu (prazno = glas nije dostupan) */
  z.object({ t: z.literal('state'), iceServers: z.array(IceServerSchema).max(8), peers: z.array(VoicePeerSchema), me: z.object({ on: z.boolean(), muted: z.boolean() }) }),
  z.object({ t: z.literal('signal'), from: Id, signal: VoiceSignalSchema }),
]);
export type VoiceHostMessage = z.infer<typeof VoiceHostMessageSchema>;

/** Ko šalje offer u paru: uvijek isti igrač (manji playerId), da se offeri ne sudare. */
export const voiceOfferer = (a: string, b: string) => (a < b ? a : b);
