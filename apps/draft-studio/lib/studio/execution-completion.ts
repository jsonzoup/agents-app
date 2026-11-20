import type { StudioRepository, Conversation } from './repository';

/** Completion is tied to a successful native call in this exact turn/step and
 * the current user's selection, never an old delivery or old generation request. */
export function textDeliveryComplete(repo: StudioRepository, conversation: Conversation, turn: number, step: number): boolean {
  const project = repo.get('project', conversation.ownerId);
  const edition = repo.list('delivery', { equals: { projectId: conversation.ownerId }, limit: 1 }).items[0];
  const cycle = repo.get('quality_cycle', conversation.ownerId);
  // A passed review still needs an approved delivery. Saving an initial
  // edition must leave the writer running so it can commit that delivery.
  const initialComplete = Boolean(edition?.data.status === 'draft' && edition.data.contentRevision === project?.revision && edition.data.contentHash === project?.data.contentHash && Array.isArray(edition.data.missingOutputs) && !edition.data.missingOutputs.length && cycle?.data.status === 'stopped');
  const delivered = edition?.data.status === 'delivered' && edition.data.contentRevision === project?.revision && edition.data.contentHash === project?.data.contentHash;
  if (project?.data.status !== 'delivered' && !initialComplete && !delivered) return false;
  const completed = repo.db.prepare(`SELECT 1 FROM studio_events r WHERE r.conversation_id=? AND r.kind='harness.event'
    AND json_extract(r.data,'$.type')='tool/result' AND json_extract(r.data,'$.data.turn')=? AND json_extract(r.data,'$.data.step')=?
    AND coalesce(json_extract(r.data,'$.data.message.isError'),0)=0
    AND EXISTS(SELECT 1 FROM studio_events c WHERE c.conversation_id=r.conversation_id AND c.kind='harness.event'
      AND json_extract(c.data,'$.type')='tool/call' AND json_extract(c.data,'$.data.turn')=?
      AND json_extract(c.data,'$.data.callId')=json_extract(r.data,'$.data.message.toolCallId')
      AND json_extract(c.data,'$.data.name')='mcp__draft_studio__delivery_save') LIMIT 1`).get(conversation.id, turn, step, turn);
  if (!completed) return false;
  // A finished initial edition is a real output, not a claim of review pass.
  // It may complete a goal after text review has stopped, with findings retained.
  const row = repo.db.prepare(`SELECT id,data FROM studio_records WHERE kind='intent'
    AND json_extract(data,'$.conversation.id')=? AND json_extract(data,'$.source')='user'
    ORDER BY created_at DESC,id DESC LIMIT 1`).get(conversation.id) as { id: string; data: string } | undefined;
  if (!row) return false;
  // A generic conversation has no structured selection. Its first saved draft
  // cannot prove a requested video is complete merely because the selection
  // list is empty; preserve the goal until a current video exists.
  const selection = repo.get<{ selection: { outputs: string[]; channels: string[] } }>('generation_request', row.id)?.data.selection;
  const text = String(JSON.parse(row.data).text);
  if (!selection && /视频|video/i.test(text) && !/(?:不要|不做|无需|不生成)\s*(?:图片[、和及与\s]*)?(?:视频|video)/i.test(text)) {
    const composition = repo.get<{ stale?: boolean; contentRevision?: number; value?: { videos?: { portrait?: unknown; landscape?: unknown } } }>('composition', conversation.ownerId);
    const videos = !composition?.data.stale && composition?.data.contentRevision === project?.revision && composition?.data.value?.videos;
    if (!videos || !videos.portrait && !videos.landscape) return false;
    if (/竖版|竖屏|portrait/i.test(text) && !videos.portrait) return false;
    if (/横版|横屏|landscape/i.test(text) && !videos.landscape) return false;
  }
  if (initialComplete) return edition?.data.intentId === row.id;
  if (delivered && edition?.data.intentId === row.id && Array.isArray(edition.data.missingOutputs) && !edition.data.missingOutputs.length) return true;
  if (selection) return selection.outputs.length > 0 && selection.outputs.every(output => ['title', 'short_title', 'summary', 'short_text', 'topics', 'text'].includes(output));
  // A request to skip images alone says nothing about whether video is wanted.
  return /纯文(?:字|本)|(?:不做|不要|无需|不生成)\s*图片[、和及与\s]*视频/.test(text);
}
