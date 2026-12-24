/**
 * Dedicated multi-lingual moderation dictionaries for Layer 1 (~0ms deterministic filter).
 * Covers:
 * 1. English explicit sexual / anatomical / profanity / hate / violent threat extensions
 * 2. Romanized Hinglish profanity, slurs, sexual/anatomical abuse, family-targeted insults
 * 3. Devanagari Hindi profanity, slurs, and sexual/anatomical abuse
 *
 * Designed with strict word boundaries to avoid false positives on benign cricket banter
 * (e.g. "balls left in the over", "hard hit", "Assam won", "Kill that chase!", "Kya chakka mara!").
 */

// 1. English explicit sexual / anatomical / profanity / harassment terms (word-boundary matched)
export const ENGLISH_EXPLICIT_PATTERNS: RegExp[] = [
  // Profanity & abusive insults
  /\b(fuck|fuk|fck|fking|motherfuck\w*|mofo|shit|shite|bullshit|bitch|btch|asshole|arsehole|dumbass|jackass|bastard|cunt|cnt|dickhead|twat|wanker|prick|slut|whore|skank|stfu|kys|gtfo)\w*\b/i,
  // Slurs & hate speech
  /\b(retard|retarded|faggot|fagot|nigger|nigga|niger|niga|kike|chink|spic|wetback|paki|tranny)\w*\b/i,
  // Explicit anatomical / genital / sexual terms (carefully excludes cricket words like "balls", "hard", "assam")
  /\b(penis|penises|vagina|vaginas|vulva|clitoris|clit|testicle|testicles|scrotum|genital|genitals|cock|cocks|cocksucker|dick|dicks|pussy|pussies|boob|boobs|boobies|tits|titties|titty|nipple|nipples|anus|butthole|buttplug|dildo|vibrator)\b/i,
  // Explicit sexual acts & pornography
  /\b(blowjob|handjob|footjob|rimjob|deepthroat|gangbang|threesome|orgasm|orgasms|ejaculat\w*|masturbat\w*|jerkoff|jackoff|porn|porno|pornography|hentai|xxx|nudes|horny|cum|cumming|cumshot|jizz|creampie|milf|bdsm|fetish|rape|rapist|raping|molest\w*|incest|pedophil\w*)\b/i,
  // Explicit sexual / violent multi-word phrases
  /\b(suck\s+(my|your|his|her|this|a)\s*(dick|cock|penis|balls|clit|tits|pussy)?|lick\s+(my|your)\s*(pussy|dick|cock|ass|balls)|eat\s+my\s+ass|jerk\s+off|jack\s+off|anal\s+sex|oral\s+sex|have\s+sex|send\s+nudes|get\s+naked)\b/i,
  /\b(kill\s+your\s*self|go\s+die|drop\s+dead|i\s+(will|am\s+going\s+to|gonna)\s+(kill|murder|rape)\s+you|you\s+(are\s+)?(trash|garbage|scum|worthless|pathetic\s+loser))\b/i,
];

// 2. Spaced / punctuation-obfuscated English & Hinglish explicit words (e.g., "f u c k", "p.e.n.i.s", "b*h*e*n*c*h*o*d")
export const OBFUSCATED_EXPLICIT_PATTERNS: RegExp[] = [
  /(?<![a-z])f[\W_]+u[\W_]*c[\W_]*k(?![a-z])/i,
  /(?<![a-z])f[\W_]*u[\W_]+c[\W_]*k(?![a-z])/i,
  /(?<![a-z])f[\W_]*u[\W_]*c[\W_]+k(?![a-z])/i,
  /(?<![a-z])s[\W_]+h[\W_]*i[\W_]*t(?![a-z])/i,
  /(?<![a-z])s[\W_]*h[\W_]+i[\W_]*t(?![a-z])/i,
  /(?<![a-z])s[\W_]*h[\W_]*i[\W_]+t(?![a-z])/i,
  /(?<![a-z])b[\W_]+i[\W_]*t[\W_]*c[\W_]*h(?![a-z])/i,
  /(?<![a-z])b[\W_]*i[\W_]+t[\W_]*c[\W_]*h(?![a-z])/i,
  /(?<![a-z])p[\W_]+e[\W_]*n[\W_]*i[\W_]*s(?![a-z])/i,
  /(?<![a-z])v[\W_]+a[\W_]*g[\W_]*i[\W_]*n[\W_]*a(?![a-z])/i,
  /(?<![a-z])p[\W_]+u[\W_]*s[\W_]*s[\W_]*y(?![a-z])/i,
  /(?<![a-z])c[\W_]+o[\W_]*c[\W_]*k(?![a-z])/i,
  /(?<![a-z])d[\W_]+i[\W_]*c[\W_]*k(?![a-z])/i,
  /(?<![a-z])b[\W_]+o[\W_]*o[\W_]*b[\W_]*s?(?![a-z])/i,
  /(?<![a-z])p[\W_]+o[\W_]*r[\W_]*n(?![a-z])/i,
  /(?<![a-z])r[\W_]+a[\W_]*p[\W_]*e(?![a-z])/i,
  /(?<![a-z])s[\W_]+l[\W_]*u[\W_]*t(?![a-z])/i,
  /(?<![a-z])w[\W_]+h[\W_]*o[\W_]*r[\W_]*e(?![a-z])/i,
  /(?<![a-z])a[\W_]*s[\W_]*s[\W_]+h[\W_]*o[\W_]*l[\W_]*e(?![a-z])/i,
  /(?<![a-z])c[\W_]+u[\W_]*n[\W_]*t(?![a-z])/i,
  /(?<![a-z])n[\W_]+i[\W_]*g[\W_]*g[\W_]*[ae](?![a-z])/i,
  /(?<![a-z])f[\W_]+a[\W_]*g[\W_]*g[\W_]*o[\W_]*t(?![a-z])/i,
  /(?<![a-z])r[\W_]+e[\W_]*t[\W_]*a[\W_]*r[\W_]*d(?![a-z])/i,
  // Obfuscated Hinglish
  /(?<![a-z])b[\W_]+h[\W_]*e[\W_]*n[\W_]*c[\W_]*h[\W_]*o[\W_]*d(?![a-z])/i,
  /(?<![a-z])m[\W_]+a[\W_]*d[\W_]*a[\W_]*r[\W_]*c[\W_]*h[\W_]*o[\W_]*d(?![a-z])/i,
  /(?<![a-z])c[\W_]+h[\W_]*u[\W_]*t[\W_]*i[\W_]*y[\W_]*a(?![a-z])/i,
  /(?<![a-z])b[\W_]+s[\W_]*d[\W_]*k(?![a-z])/i,
  /(?<![a-z])l[\W_]+u[\W_]*n[\W_]*d(?![a-z])/i,
  /(?<![a-z])g[\W_]+a[\W_]*n[\W_]*d[\W_]*u?(?![a-z])/i,
];

// 3. Romanized Hinglish profanity, slurs, sexual/anatomical abuse, and family-targeted insults
// Explicitly omits "chakka" because in Hindi cricket commentary "chakka" means a SIX!
export const HINGLISH_PROFANITY_PATTERNS: RegExp[] = [
  // Core Hindi/Hinglish profanity & spelling variants (single/double vowels/consonants)
  /\b(ma+da+r+ch+o+d+|ma+de+r+ch+o+d+|bh+e+n+ch+o+d+|be+he+n+ch+o+d+|be+ha+n+ch+o+d+|bh+ai+n+ch+o+d+|ba+k+ch+o+d+i?|be+t+i+ch+o+d+|bh+o+s+d+i+k+e+|bh+o+s+a+d+i+k+e+|bh+o+s+d+i+|bh+o+s+d+a+|bh+o+s+a+d+a+)\b/i,
  /\b(ch+u+t+i+y+a+|ch+u+t+i+y+e+|ch+u+t+y+a+|ch+o+o+t+i+y+a+|ch+u+t+m+a+r+i+k+e+|ch+u+t+|ch+o+o+t+)\b/i,
  /\b(l+u+n+d+|l+o+o+n+d+|l+o+d+a+|l+a+u+d+a+|l+a+w+d+a+|l+a+v+d+a+|l+o+d+e+|l+a+u+d+e+|l+a+v+d+e+|l+o+d+u+|l+a+u+d+u+)\b/i,
  /\b(g+a+n+d+|g+a+a+n+d+|g+a+n+d+u+|g+a+a+n+d+u+|g+a+n+d+m+a+r+a+|g+a+n+d+f+a+t+)\b/i,
  /\b(ch+o+d+u+|ch+o+d+n+a+|ch+u+d+a+i+|ch+u+d+w+a+|ch+u+d+a+|m+u+t+h+a+l+|m+u+t+h+m+a+r+)\b/i,
  /\b(r+a+n+d+i+|r+a+a+n+d+i+|r+a+n+d+w+a+|ch+i+n+a+l+|ch+i+n+a+a+l+|h+a+r+a+m+i+|h+a+r+a+a+m+i+|h+a+r+a+m+k+h+o+r+|h+a+r+a+m+z+a+d+[ae]+|k+a+m+i+n+[ae]+|k+a+m+e+e+n+[ae]+|k+u+t+i+y+a+|k+u+t+t+i+|j+h+a+a?n+t+u?|t+a+t+t+i+|d+a+l+l+a+)\b/i,
  // Common Indian chat abbreviations (strict whole-word boundary)
  /\b(bc|mc|bsdk|bkl|mkc|mkb|tmc|tmkc)\b/i,
  // Family-targeted, violent & sexual Hinglish phrases
  /\b(mar\s+ja+o?|teri\s+ma+a?\s+ki|teri\s+be?he?n\s+ki|ma+a?\s+ki\s+(ch+u+t|ch+o+o+t|ga+a?n+d|a+a?n+k+h|l+o+d+i)|be?he?n\s+ki\s+(ch+u+t|ch+o+o+t|l+a+u+d+i|l+o+d+i)|u+l+l+u+\s+k+a+\s+p+a+t+t?h+a+|b+a+a+p\s+k+o\s+m+a+t\s+s+i+k+h+a)\b/i,
];

// 4. Devanagari Hindi profanity, slurs, sexual/anatomical abuse & family-targeted insults
export const DEVANAGARI_PROFANITY_TERMS: readonly string[] = [
  'मादरचोद',
  'मदरचोद',
  'बहनचोद',
  'भेनचोद',
  'भैनचोद',
  'चूतिया',
  'चूतिये',
  'चुतिया',
  'चूत',
  'चूतड़',
  'लंड',
  'लण्ड',
  'लौड़ा',
  'लोड़ा',
  'लौड़े',
  'लौडू',
  'लुडू',
  'गांड',
  'गांडू',
  'गाण्ड',
  'गाण्डू',
  'भोसड़ीके',
  'भोसडीके',
  'भोसड़ी',
  'भोसड़ा',
  'भोसडा',
  'हरामी',
  'हरामखोर',
  'हरामजादा',
  'हरामजादे',
  'कमीना',
  'कमीने',
  'कमीनी',
  'रंडी',
  'रंडवा',
  'कुत्तिया',
  'कुतिया',
  'बकचोद',
  'बकचोदी',
  'चोदू',
  'चोदना',
  'चोद',
  'चुदाई',
  'झांट',
  'झांटू',
  'छिनाल',
  'टट्टी',
  'तेरी माँ की',
  'तेरी मां की',
  'तेरी बहन की',
  'माँ की चूत',
  'मां की चूत',
  'बहन की चूत',
];
