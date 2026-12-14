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
