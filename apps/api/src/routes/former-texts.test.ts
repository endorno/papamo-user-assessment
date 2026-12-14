import {
  assessmentCreateResponseSchema,
  assessmentResponseSchema,
  childDetailResponseSchema,
  childrenResponseSchema,
  reportResponseSchema,
  type WordedChoice,
} from '@papamo/shared';
import { applyD1Migrations } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import {
  createChild,
  createCompletedAssessment,
  createTestClient,
  onboard,
  request,
  testEnv,
} from '../test-utils/api-client';

/**
 * お困りごと・見えた動作の文言を変えたあとも、変える前の文言で保存した本番のデータが、
 * 一覧・子どもページ・入力画面・レポート・次の回の作成まで通しで扱えることを確かめる。
 * まだマスタに実際の過去の文言（formerTexts）が無いので、SIMULATED のとおりに文言を変えたことにする
 * （読み替えの対応を作る buildFormerTextMap に渡る選択肢へ formerTexts を足す）。
 * shared の schema/former-texts.test.ts が、マスタのすべての過去の文言を個別に確かめる。
 */
const SIMULATED = vi.hoisted(() => ({
  trouble: { former: '（変更前）よく物にぶつかる', current: 'よく物にぶつかる・つまずく' },
  observation: { label: '見えた動作（ラインウォーク）', former: '（変更前）体が大きく揺れる', current: '体が左右や前後に大きく揺れる' },
}));

vi.mock('../../../../packages/shared/src/master/former-texts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../packages/shared/src/master/former-texts')>();
  const simulated: Record<string, { former: string; current: string }> = {
    'お困りごと': SIMULATED.trouble,
    [SIMULATED.observation.label]: SIMULATED.observation,
  };
  return {
    ...actual,
    buildFormerTextMap: (choices: readonly WordedChoice[], label: string) => actual.buildFormerTextMap(
      choices.map((choice) => (simulated[label]?.current === choice.text
        ? { ...choice, formerTexts: [...actual.formerTextsOf(choice), simulated[label]!.former] }
        : choice)),
      label,
    ),
  };
});

beforeAll(async () => {
  await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
});

/** 保存済みの JSON の中の今の文言を、変える前の文言に書き換える（文言を変える前に保存した行を再現する）。 */
function withFormerTexts(json: string) {
  return json
    .replaceAll(SIMULATED.trouble.current, SIMULATED.trouble.former)
    .replaceAll(SIMULATED.observation.current, SIMULATED.observation.former);
}

describe('選択肢の文言を変える前に保存したデータ', () => {
  it('一覧・子どもページ・入力画面・レポートで読め、次の回へ今の文言で引き継ぎ、保存し直すと今の文言になる', async () => {
    const client = await createTestClient();
    await onboard(client);
    const child = await createChild(client, 'ゆい');
    const assessment = await createCompletedAssessment(client, child.id);

    // 見えた動作も選んでおく（完了後の自動保存はレポートを作り直さないので、レポートを更新して反映する）。
    const detail = assessmentResponseSchema.parse(await (await request(client, `/assessments/${assessment.id}`)).json()).assessment;
    const patched = await request(client, `/assessments/${assessment.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ data: { ...detail.data, observations: { post: [SIMULATED.observation.current] } }, updatedAt: detail.updatedAt }),
    });
    const afterPatch = assessmentResponseSchema.parse(await patched.json()).assessment;
    const completed = await request(client, `/assessments/${assessment.id}/complete`, {
      method: 'POST',
      body: JSON.stringify({ updatedAt: afterPatch.updatedAt }),
    });
    expect(completed.status).toBe(200);

    // 文言を変える前に保存した行にする（入力・レポートを作ったときの入力・レポートの本文）。
    const stored = await testEnv.DB.prepare('SELECT a.data, r.assessment_input, r.content FROM assessments a JOIN reports r ON r.assessment_id = a.id WHERE a.id = ?')
      .bind(assessment.id).first<{ data: string; assessment_input: string; content: string }>();
    await testEnv.DB.batch([
      testEnv.DB.prepare('UPDATE assessments SET data = ? WHERE id = ?').bind(withFormerTexts(stored!.data), assessment.id),
      testEnv.DB.prepare('UPDATE reports SET assessment_input = ?, content = ? WHERE assessment_id = ?')
        .bind(withFormerTexts(stored!.assessment_input), withFormerTexts(stored!.content), assessment.id),
    ]);

    expect((await request(client, '/children')).status).toBe(200);
    const childResponse = await request(client, `/children/${child.id}`);
    expect(childResponse.status).toBe(200);
    childDetailResponseSchema.parse(await childResponse.json());
    childrenResponseSchema.parse(await (await request(client, '/children')).json());

    // 入力画面には今の文言で出し、レポートを作ったときの入力とも食い違わない（未反映の変更にならない）。
    const read = assessmentResponseSchema.parse(await (await request(client, `/assessments/${assessment.id}`)).json()).assessment;
    expect(read.data.troubles).toEqual([SIMULATED.trouble.current]);
    expect(read.data.observations.post).toEqual([SIMULATED.observation.current]);
    expect(read.reported?.data.troubles).toEqual([SIMULATED.trouble.current]);
    const report = reportResponseSchema.parse(await (await request(client, `/assessments/${assessment.id}/report`)).json());
    expect(report.hasUnreportedChanges).toBe(false);
    // レポートの本文は作成時の文言のまま（作り直さない）。
    expect(report.report.troubles.current).toEqual([SIMULATED.trouble.former]);

    // 自動保存すると、今の文言で保存し直す。
    const resaved = await request(client, `/assessments/${assessment.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ data: read.data, updatedAt: read.updatedAt }),
    });
    expect(resaved.status).toBe(200);
    const row = await testEnv.DB.prepare('SELECT data FROM assessments WHERE id = ?').bind(assessment.id).first<{ data: string }>();
    expect(row!.data).toContain(SIMULATED.trouble.current);
    expect(row!.data).not.toContain(SIMULATED.trouble.former);

    // 次の回は、前の回のお困りごとを今の文言で引き継ぐ。
    const next = await request(client, `/children/${child.id}/assessments`, { method: 'POST', body: JSON.stringify({ unlockExt: false }) });
    expect(next.status).toBe(201);
    const nextId = assessmentCreateResponseSchema.parse(await next.json()).assessment.id;
    const nextDetail = assessmentResponseSchema.parse(await (await request(client, `/assessments/${nextId}`)).json()).assessment;
    expect(nextDetail.data.troubles).toEqual([SIMULATED.trouble.current]);
    expect(nextDetail.previous?.troubles).toEqual([SIMULATED.trouble.current]);
  });
});
