import { describe, expect, it } from 'vitest';

import { PYRAMID_BLOCKS } from './domains';
import {
  activeExerciseKeys,
  bandName,
  bandPositionOf,
  CORE_EXERCISE_KEYS,
  EXERCISES,
  EXT_EXERCISE_KEYS,
  isMeasured,
  ladderLabel,
  levelValue,
  MAX_EXERCISE_LEVEL,
  maxLevelOf,
  MIN_EXERCISE_LEVEL,
  RADAR_MAX_LEVEL,
} from './exercises';

describe('種目マスタ', () => {
  it('ラダーと帯の上限が種目ごとの maxLevel とそろっている', () => {
    for (const exercise of EXERCISES) {
      expect(exercise.ladder, exercise.key).toHaveLength(exercise.maxLevel);
      expect(exercise.bands.at(-1)?.to, exercise.key).toBe(exercise.maxLevel);
      // 帯は Lv の昇順に並べる（bandOf が最初に超えた帯を返すため）。
      const tops = exercise.bands.map((band) => band.to);
      expect([...tops].sort((a, b) => a - b), exercise.key).toEqual(tops);
    }
  });

  it('あしあとものまね・信号ゲームは Lv20、ほかは Lv30 まで', () => {
    expect(EXERCISES.map((exercise) => [exercise.key, exercise.maxLevel])).toEqual([
      ['post', 30], ['eyeh', 30], ['hand', 30], ['sacc', 20], ['inhi', 20],
    ]);
  });

  it('帯の力の名前とブロックはどれも空でなく、ブロックはピラミッドの要素にある', () => {
    for (const exercise of EXERCISES) {
      for (const band of exercise.bands) {
        expect(band.ability, `${exercise.key} ${band.name}`).not.toBe('');
        expect(band.blocks.length, `${exercise.key} ${band.name}`).toBeGreaterThanOrEqual(2);
        for (const block of band.blocks) expect(PYRAMID_BLOCKS, `${exercise.key} ${band.name}`).toContain(block);
      }
    }
  });

  it('帯の上限まで届いたら通過とし、次の帯を取り組み中にする', () => {
    const position = (level: number) => {
      const { passed, current } = bandPositionOf('post', level);
      return [passed?.name ?? null, current?.name ?? null];
    };
    expect(position(0)).toEqual([null, '17cm一巡']);
    expect(position(6)).toEqual([null, '17cm一巡']);
    expect(position(7)).toEqual(['17cm一巡', '8.5cm一巡']);
    expect(position(12)).toEqual(['17cm一巡', '8.5cm一巡']);
    expect(position(14)).toEqual(['8.5cm一巡', 'VOR']);
    expect(position(30)).toEqual(['VORc・言語負荷', null]);
  });

  // ラダーの段を足し引きしたときに、帯の区切りだけが取り残されないようにする。
  // 区切りと各帯の最初の段は「グーパータッチ_修正指示書」（2026-12-20。PdM 確認済み）のとおり。
  it('グーパータッチの帯は、修正指示書の区切りで、各帯の最初の段がその帯の課題になっている', () => {
    const hand = EXERCISES.find((exercise) => exercise.key === 'hand');
    const firstLevelOf = (index: number) => (index === 0 ? 1 : (hand?.bands[index - 1]?.to ?? 0) + 1);
    expect(hand?.bands.map((band, index) => [band.name, firstLevelOf(index), band.to, ladderLabel('hand', firstLevelOf(index))])).toEqual([
      ['目と手の連携', 1, 5, 'パータッチ片手／手の移動なし'],
      ['手形の切り替え', 6, 9, 'グーパー／手の移動なし ※ここからスライド使用'],
      ['じゃんけんルール', 10, 11, 'じゃんけんに勝つ／課題の両手同じ ※以降はグーチョキパー'],
      ['左右別ルール', 12, 13, '右手あいこ・左手勝つ／課題の両手同じ'],
      ['視空間対応・交差', 14, 16, '両手クロス×あいこ／混合課題'],
      ['処理速度', 17, 19, 'あいこ／混合課題＋スピードUP（提示3秒）'],
      ['「負ける」ルール', 20, 24, 'じゃんけんに負ける／課題の両手同じ'],
      ['視覚性ワーキングメモリ', 25, 27, '2〜3課題を記憶→あいこ（順に提示し消去、1つ3秒を目安に想起）'],
      ['干渉抑制・ルール切り替え', 28, 30, '指示に従ってじゃんけん／文字干渉＋混合ルール'],
    ]);
    // 並びがレポートの①②になる。9段目は修正指示書で言語機能を先にした（2026-12-20。付録Bも同じ）。
    expect(hand?.bands.at(-1)?.blocks).toEqual(['言語機能', '眼球運動']);
  });

  it('レーダーの目盛り上限は全種目の上限と一致する', () => {
    expect(RADAR_MAX_LEVEL).toBe(MAX_EXERCISE_LEVEL);
    expect(MAX_EXERCISE_LEVEL).toBe(Math.max(...EXERCISES.map((exercise) => exercise.maxLevel)));
  });

  it('4・5種目目が未開放なら基本の3種目だけを対象にする', () => {
    expect(activeExerciseKeys(false)).toEqual([...CORE_EXERCISE_KEYS]);
    expect(activeExerciseKeys(true)).toEqual([...CORE_EXERCISE_KEYS, ...EXT_EXERCISE_KEYS]);
    expect(CORE_EXERCISE_KEYS).toHaveLength(3);
    expect(EXT_EXERCISE_KEYS).toHaveLength(2);
  });

  it('Lv0 も記録した到達として扱い、記録のない種目だけを比較で0にする', () => {
    expect(isMeasured(undefined)).toBe(false);
    expect(isMeasured(MIN_EXERCISE_LEVEL)).toBe(true);
    expect(isMeasured(1)).toBe(true);
    expect(levelValue(undefined)).toBe(0);
    expect(levelValue(MIN_EXERCISE_LEVEL)).toBe(0);
    expect(levelValue(12)).toBe(12);
  });

  it('Lv0 には帯がなく、課題文の代わりに「実施不可」を返す', () => {
    expect(bandName('post', MIN_EXERCISE_LEVEL)).toBe('Lv0');
    expect(bandName('post', 1)).toBe('17cm一巡');
    expect(ladderLabel('post', MIN_EXERCISE_LEVEL)).toBe('実施不可');
    expect(ladderLabel('post', 1)).not.toBe('');
    // 上限のLvまでは必ず課題文がある。
    expect(ladderLabel('post', maxLevelOf('post'))).not.toBe('');
  });

  // 文言を変えたときの読み替えそのものは schema/former-texts.test.ts で確かめる。
  it('見えた動作の項目に置けるのは text・condition・formerTexts だけ（formerTexts の書き間違いで、過去の文言の読み替えが効かないのを防ぐ）', () => {
    for (const exercise of EXERCISES) {
      for (const observation of exercise.observations) {
        expect(Object.keys(observation).filter((key) => !['text', 'condition', 'formerTexts'].includes(key)), `${exercise.key} ${observation.text}`).toEqual([]);
      }
    }
  });
});
