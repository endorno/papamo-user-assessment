import styles from './Pagination.module.css';

/** この数までのページは「…」で省かずに全部並べる。 */
const PAGES_WITHOUT_GAP = 7;

/**
 * 並べるページ番号。最初・最後と、いまのページの前後だけを出し、間は「…」でつなぐ。
 * 1つだけ飛ぶところ（1 … 3）は「…」にせず番号を出す。
 */
export function pageItems(page: number, pageCount: number): (number | 'gap')[] {
  if (pageCount <= PAGES_WITHOUT_GAP) return Array.from({ length: pageCount }, (_, index) => index + 1);
  const numbers = [...new Set([1, page - 1, page, page + 1, pageCount])]
    .filter((value) => value >= 1 && value <= pageCount)
    .sort((first, second) => first - second);
  const items: (number | 'gap')[] = [];
  numbers.forEach((value, index) => {
    const previous = numbers[index - 1];
    if (previous !== undefined && value - previous === 2) items.push(previous + 1);
    if (previous !== undefined && value - previous > 2) items.push('gap');
    items.push(value);
  });
  return items;
}

interface PaginationProps {
  page: number;
  pageCount: number;
  onChange: (page: number) => void;
  /** 読み上げ用の名前（例「お子さまの一覧のページ」）。 */
  label: string;
}

/** ページ送り。スマホ幅では番号を畳み、「前へ・N / M・次へ」だけにする。 */
export function Pagination({ page, pageCount, onChange, label }: PaginationProps) {
  if (pageCount <= 1) return null;
  return (
    <nav className={styles.pagination} aria-label={label}>
      <button className={styles.step} type="button" disabled={page <= 1} onClick={() => onChange(page - 1)}>
        <span aria-hidden="true">‹ </span>前へ
      </button>
      <ol className={styles.pages}>
        {pageItems(page, pageCount).map((item, index) => (item === 'gap' ? (
          <li className={styles.gap} key={`gap-${index}`} aria-hidden="true">…</li>
        ) : (
          <li key={item}>
            <button
              type="button"
              aria-label={`${item}ページ目`}
              aria-current={item === page ? 'page' : undefined}
              onClick={() => onChange(item)}
            >
              {item}
            </button>
          </li>
        )))}
      </ol>
      <span className={styles.compact}>{page} / {pageCount}ページ</span>
      <button className={styles.step} type="button" disabled={page >= pageCount} onClick={() => onChange(page + 1)}>
        次へ<span aria-hidden="true"> ›</span>
      </button>
    </nav>
  );
}
