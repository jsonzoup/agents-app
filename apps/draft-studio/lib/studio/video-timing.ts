import { StudioError } from './repository';
import type { VoiceWord } from '../../server/video-voice';

/** Reject malformed/overlapping timestamps before animation or encoding. */
export function validateVideoWords(value: unknown): asserts value is VoiceWord[] {
  if (!Array.isArray(value) || !value.length || value.some((word, index) =>
    !word || typeof word.text !== 'string' || !word.text.trim() ||
    !Number.isFinite(word.begin_time) || !Number.isFinite(word.end_time) ||
    word.begin_time < 0 || word.end_time <= word.begin_time ||
    index > 0 && word.begin_time < value[index - 1].end_time - 15
  )) throw new StudioError('VIDEO_WORD_TIMING', '口播时间戳缺失、无效或重叠，未开始渲染。', 422);
}
