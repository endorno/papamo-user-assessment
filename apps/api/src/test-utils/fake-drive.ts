import { GoogleDriveError, type DriveClient, type DriveConnection } from '../services/google-drive';

export type FakeDriveOperation = 'get' | 'createFolder' | 'update' | 'shareAsReader' | 'createPdf' | 'replacePdf' | 'trash';

export interface FakeDriveItem {
  id: string;
  name: string;
  kind: 'folder' | 'pdf';
  parents: string[];
  trashed: boolean;
  content?: Uint8Array;
}

/** テスト用の Googleドライブ。実際の API と同じく、ゴミ箱の親フォルダの中身もゴミ箱扱いにする。 */
export class FakeDrive implements DriveClient {
  readonly rootFolderId = 'root-folder';
  readonly items = new Map<string, FakeDriveItem>();
  readonly shares: { id: string; email: string }[] = [];
  failWith: GoogleDriveError | null = null;
  /** 操作ごとに失敗させる（ほかの操作は通す）。 */
  readonly failOn = new Map<FakeDriveOperation, GoogleDriveError>();
  /**
   * 操作の直前に呼ぶ。同時に動いた別の処理を割り込ませるのに使う（DB を書き換える、先に同じ変更を済ませる、など）。
   * 投げたエラーはその操作の失敗になる。
   */
  beforeOperation: ((operation: FakeDriveOperation, id: string | null) => void | Promise<void>) | null = null;
  /** API を呼んだ回数（Drive に触れないことを確かめるため）。 */
  calls = 0;
  private sequence = 0;

  constructor() {
    this.items.set(this.rootFolderId, { id: this.rootFolderId, name: '保存先', kind: 'folder', parents: [], trashed: false });
  }

  connection(): DriveConnection {
    return { client: this, rootFolderId: this.rootFolderId };
  }

  /** 同時実行のテストで処理が交互に進むよう、毎回いったん譲る。 */
  private async step(operation: FakeDriveOperation, id: string | null = null) {
    this.calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 0));
    await this.beforeOperation?.(operation, id);
    const failure = this.failWith ?? this.failOn.get(operation);
    if (failure) throw failure;
  }

  private isTrashed(item: FakeDriveItem): boolean {
    if (item.trashed) return true;
    return item.parents.some((parentId) => {
      const parent = this.items.get(parentId);
      return parent ? this.isTrashed(parent) : false;
    });
  }

  /** ゴミ箱にないものだけを、親フォルダと種類で絞って返す。 */
  live(parentId: string, kind?: FakeDriveItem['kind']) {
    return [...this.items.values()].filter((item) => (
      item.parents.includes(parentId) && !this.isTrashed(item) && (!kind || item.kind === kind)
    ));
  }

  private add(name: string, kind: FakeDriveItem['kind'], parentId: string, content?: Uint8Array) {
    if (!this.items.has(parentId)) throw new GoogleDriveError('create', 404, 'notFound');
    this.sequence += 1;
    const id = `${kind}-${this.sequence}`;
    this.items.set(id, { id, name, kind, parents: [parentId], trashed: false, ...(content ? { content } : {}) });
    return id;
  }

  async get(id: string) {
    await this.step('get', id);
    const item = this.items.get(id);
    return item ? { id: item.id, name: item.name, parents: [...item.parents], trashed: this.isTrashed(item) } : null;
  }

  async createFolder(name: string, parentId: string) {
    await this.step('createFolder', parentId);
    return this.add(name, 'folder', parentId);
  }

  async update(id: string, changes: { name?: string; moveTo?: string; moveFrom?: string[] }) {
    await this.step('update', id);
    const item = this.items.get(id);
    if (!item) throw new GoogleDriveError('update', 404, 'notFound');
    if (changes.name !== undefined) item.name = changes.name;
    if (changes.moveTo) {
      item.parents = [...item.parents.filter((parentId) => !changes.moveFrom?.includes(parentId)), changes.moveTo];
    }
  }

  async shareAsReader(id: string, email: string) {
    await this.step('shareAsReader', id);
    this.shares.push({ id, email });
  }

  async createPdf(name: string, parentId: string, pdf: Uint8Array) {
    await this.step('createPdf', parentId);
    return this.add(name, 'pdf', parentId, pdf);
  }

  async replacePdf(id: string, name: string, pdf: Uint8Array) {
    await this.step('replacePdf', id);
    const item = this.items.get(id);
    if (!item) return false;
    item.name = name;
    item.content = pdf;
    item.trashed = false;
    return true;
  }

  async trash(id: string) {
    await this.step('trash', id);
    const item = this.items.get(id);
    if (item) item.trashed = true;
  }
}
