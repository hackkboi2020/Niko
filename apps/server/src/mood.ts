import type { Mood, MoodName } from './types.ts';

const SAD = /\b(sad|depress|cry|crying|died|death|passed away|funeral|grief|miss (him|her|them)|lonely|heartbroken|üzgün|üzül|ağla|ölüm|öldü|vefat|kaybettim|yalnız|kötüyüm|hastanede)\b/i;
const EMERGENCY = /\b(emergency|ambulance|suicide|kill myself|self harm|chest pain|can'?t breathe|overdose|acil|intihar|nefes alamıyorum|göğüs ağrısı|zehirlen)\b/i;
const SCARED = /\b(scared|afraid|terrified|help me|danger|threat|stalk|abuse|panic|korkuyorum|yardım et|tehlike|panik)\b/i;
const HAPPY = /\b(thanks|thank you|great|awesome|amazing|love (it|you)|happy|excited|yay|haha|lol|teşekkür|harika|mükemmel|seviyorum|mutluyum|süper|çok iyi)\b/i;
const ANGRY = /\b(stupid|idiot|useless|shut up|hate you|worst|angry|furious|aptal|salak|işe yaramaz|senden nefret|kötüsün)\b/i;
const WARM = /\b(friend|arkadaş|my sister|kardeşim|family|aile|anne|mother|baba|father|love)\b/i;

function score(pattern: RegExp, text: string): number {
  const m = text.match(pattern);
  return m ? 1 : 0;
}

export function deriveMood(input: {
  userText: string;
  replyText: string;
  usedTools: boolean;
  failed: boolean;
  hadMemory?: boolean;
}): Mood {
  const { userText, replyText, usedTools, failed } = input;
  if (failed) return { name: 'error', intensity: 0.9 };
  const u = userText || '';
  const r = replyText || '';

  if (score(EMERGENCY, u) || score(EMERGENCY, r)) return { name: 'protective', intensity: 1 };
  if (score(SCARED, u)) return { name: 'protective', intensity: 0.85 };
  if (score(SAD, u)) return { name: 'gentle', intensity: 0.9 };
  if (score(ANGRY, u)) return { name: 'concerned', intensity: 0.65 };
  if (score(HAPPY, u) || /\b(happy to help|glad|wonderful|great to hear|harika|memnuniyetle|sevgiler)\b/i.test(r)) {
    return { name: 'happy', intensity: 0.8 };
  }
  if (usedTools) return { name: 'curious', intensity: 0.75 };
  if (score(WARM, u) || /\?\s*$/.test(u.trim())) return { name: 'curious', intensity: 0.5 };
  return { name: 'calm', intensity: 0.35 };
}

export const MOOD_NAMES: MoodName[] = ['calm', 'happy', 'curious', 'gentle', 'protective', 'concerned', 'error'];
