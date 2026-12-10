import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

import type { AdminCoach } from '@papamo/shared';
import { coachLabel, matchesCoach } from '../utils/admin';
import adminStyles from '../styles/admin.module.css';

/** 一度に出す候補の数。コーチは数百名いるので、名前・メールを打って絞ってもらう。 */
const MAX_OPTIONS = 8;

interface CoachComboboxProps<T extends AdminCoach> {
  /** 入力欄の id。見出しは `${id}-label` の要素（label）に置く。 */
  id: string;
  /** 選べるコーチ（この順に出す）。 */
  coaches: readonly T[];
  value: string | null;
  /** 選んだコーチの表示。候補に無いコーチ（一覧の読み込み前など）も名前で出せるよう別に受ける。 */
  selected: AdminCoach | undefined;
  onChange: (coachId: string | null) => void;
  placeholder?: string;
  disabled?: boolean;
  /** 候補の2行目に足す内容（担当の人数など）。 */
  describe?: (coach: T) => ReactNode;
  /** 候補の一覧を読み込めていないときの案内。 */
  unavailableMessage?: string | null;
}

/**
 * コーチを名前・メールで探して1人選ぶ欄（WAI-ARIA の combobox）。300名を select に並べると探せないため。
 * 選んだ後は名前の札にし、「×」で選び直す。
 */
export function CoachCombobox<T extends AdminCoach>({
  id,
  coaches,
  value,
  selected,
  onChange,
  placeholder = '名前・メールで探す',
  disabled = false,
  describe,
  unavailableMessage = null,
}: CoachComboboxProps<T>) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [focusInput, setFocusInput] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const labelId = `${id}-label`;
  const listId = `${id}-list`;

  const matches = useMemo(() => coaches.filter((coach) => matchesCoach(coach, query)), [coaches, query]);
  const shown = matches.slice(0, MAX_OPTIONS);
  const active = open ? shown[Math.min(activeIndex, shown.length - 1)] : undefined;

  // 選び直すとき（札の「×」）は、続けて打てるよう入力欄へ移る。
  useEffect(() => {
    if (!focusInput || value) return;
    inputRef.current?.focus();
    setFocusInput(false);
  }, [focusInput, value]);

  function choose(coach: T) {
    onChange(coach.id);
    setQuery('');
    setOpen(false);
    setActiveIndex(0);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((current) => Math.max(0, Math.min(shown.length - 1, current + step)));
      return;
    }
    if (event.key === 'Enter' && active) {
      // フォームの送信より先に、候補を選ぶ操作として扱う。
      event.preventDefault();
      choose(active);
      return;
    }
    if (event.key === 'Escape') {
      if (open) setOpen(false);
      else setQuery('');
    }
  }

  if (value) {
    return (
      <div className={adminStyles.comboChip} role="group" aria-labelledby={labelId}>
        <span className={adminStyles.comboChipText}>
          <span className={adminStyles.comboChipName}>{selected ? coachLabel(selected) : '選んだコーチ'}</span>
          {selected?.displayName ? <span className={adminStyles.comboChipMeta}>{selected.email}</span> : null}
        </span>
        <button
          type="button"
          disabled={disabled}
          aria-label={`${selected ? coachLabel(selected) : '選んだコーチ'}の選択を外す`}
          onClick={() => {
            onChange(null);
            setFocusInput(true);
          }}
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>
    );
  }

  return (
    <div className={adminStyles.combo}>
      <input
        ref={inputRef}
        id={id}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={active ? `${id}-option-${active.id}` : undefined}
        value={query}
        placeholder={placeholder}
        autoComplete="off"
        disabled={disabled}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
          setActiveIndex(0);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={handleKeyDown}
      />
      <div className={adminStyles.comboPopup} hidden={!open}>
        {unavailableMessage ? <p className={adminStyles.comboNote}>{unavailableMessage}</p> : null}
        <ul className={adminStyles.comboList} id={listId} role="listbox" aria-labelledby={labelId}>
          {shown.map((coach, index) => (
            <li
              key={coach.id}
              id={`${id}-option-${coach.id}`}
              role="option"
              aria-selected={coach === active}
              // 入力欄のフォーカスを外さずに選べるよう、押した時点では何もしない。
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => choose(coach)}
            >
              <span className={adminStyles.comboOptionName}>{coachLabel(coach)}</span>
              <span className={adminStyles.comboOptionMeta}>
                {coach.displayName ? coach.email : null}
                {coach.displayName && describe ? '・' : null}
                {describe?.(coach)}
              </span>
            </li>
          ))}
        </ul>
        {!unavailableMessage && shown.length === 0 ? <p className={adminStyles.comboNote}>当てはまるコーチがいません。</p> : null}
        {matches.length > shown.length ? (
          <p className={adminStyles.comboNote}>ほか{matches.length - shown.length}名。名前やメールを続けて入力すると絞り込めます。</p>
        ) : null}
      </div>
    </div>
  );
}
