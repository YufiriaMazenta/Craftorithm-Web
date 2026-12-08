/**
 * 从用户选中的目录里找出 Craftorithm 的数据文件。
 *
 * 用户手上有三种层级的目录，指向的其实是同一批文件：
 *   1. 服务端根目录        —— 里面是 plugins/、world/、server.properties…
 *   2. plugins/ 目录       —— 里面是 Craftorithm/ 与其它插件
 *   3. plugins/Craftorithm/ —— 里面是 recipes/、triggers/、item_packs.yml
 *
 * 三种都要能直接选，不必先手动进到某一层。做法是按每个文件相对所选目录的
 * 路径匹配：只要路径里出现 `plugins/Craftorithm/`（大小写不敏感），后面
 * 的部分就是数据目录里的相对位置；没出现时退一步，看所选目录自己是不是
 * Craftorithm 数据目录（直接含 recipes/ 或 triggers/）。
 *
 * 纯前端，不上传任何内容：浏览器只在本地读取用户选中的文件。
 */

/** 相对所选目录的路径，统一成小写 + 正斜杠。 */
function pathOf(file: File): string {
  const raw = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
  return raw.replace(/\\/g, '/').toLowerCase();
}

/** 所选目录的根名：webkitRelativePath 的第一段。 */
function rootName(file: File): string {
  return pathOf(file).split('/')[0] ?? '';
}

/** 去掉 webkitRelativePath 的第一段（所选目录本身），得到目录内的相对路径。 */
function innerPath(file: File): string {
  const path = pathOf(file);
  const slash = path.indexOf('/');
  return slash === -1 ? path : path.slice(slash + 1);
}

/** 用户选中的是哪一层。 */
export type SelectedLevel =
  | 'server' // 服务端根目录（含 plugins/）
  | 'plugins' // plugins/ 目录
  | 'data' // plugins/Craftorithm/ 数据目录
  | 'unknown';

/** Craftorithm 数据目录里的位置。 */
export type DataKind = 'recipe' | 'itemPacks' | 'triggers' | 'other';

export interface ScannedFile {
  file: File;
  kind: DataKind;
  /** 数据目录里的相对路径，例如 recipes/shaped.yml */
  dataPath: string;
}

export interface ScanResult {
  level: SelectedLevel;
  /** 识别到的数据目录相对所选目录的路径，没有则为空串 */
  dataRoot: string;
  files: ScannedFile[];
  /** 所选目录里 YAML 文件的总数（含未识别的），用于提示「跳过了多少」 */
  yamlTotal: number;
}

/**
 * 判断数据目录里的一个相对路径属于哪一类。
 *
 * 插件只读这三个位置（RecipeManager.RECIPE_FILE_FOLDER、TriggerManager.
 * TRIGGER_FOLDER、ItemManager 的 item_packs.yml），其它文件（config.yml、
 * menus/ 等）编辑器一律不碰。
 */
function classify(dataPath: string): DataKind {
  if (dataPath === 'item_packs.yml' || dataPath === 'item_packs.yaml') return 'itemPacks';
  if (dataPath.startsWith('recipes/')) return 'recipe';
  if (dataPath.startsWith('triggers/')) return 'triggers';
  return 'other';
}

/**
 * 在一批文件里定位数据目录。
 *
 * 逐个文件试两种解释：
 *   a) 路径里有 `plugins/craftorithm/` → 它后面那段就是数据目录里的位置
 *   b) 没有 plugins/ 这一层，但所选目录直接含 recipes/ 或 triggers/
 *      → 所选目录本身就是数据目录
 * 取能解释出最多文件的那一种，避免服务端根目录里碰巧有个同名目录时误判。
 */
export function scanServerDirectory(files: File[]): ScanResult {
  const yaml = files.filter((file) => /\.ya?ml$/i.test(file.name));
  const viaPlugins: ScannedFile[] = [];
  const viaDirect: ScannedFile[] = [];
  let pluginsRoot = '';

  for (const file of yaml) {
    const path = pathOf(file);
    const marker = path.indexOf('plugins/craftorithm/');
    if (marker !== -1) {
      const dataPath = path.slice(marker + 'plugins/craftorithm/'.length);
      const kind = classify(dataPath);
      if (kind !== 'other') {
        viaPlugins.push({ file, kind, dataPath });
        // 数据目录相对所选目录的路径：保留原始大小写不便，这里只用于提示
        const full = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
        const at = full.replace(/\\/g, '/').toLowerCase().indexOf('plugins/craftorithm/');
        pluginsRoot = full.replace(/\\/g, '/').slice(0, at + 'plugins/Craftorithm/'.length);
      }
      continue;
    }
    const inner = innerPath(file);
    const kind = classify(inner);
    if (kind !== 'other') viaDirect.push({ file, kind, dataPath: inner });
  }

  const usePlugins = viaPlugins.length > 0;
  const picked = usePlugins ? viaPlugins : viaDirect;
  const first = yaml[0];

  /*
   * 层级看 dataRoot 而不是「第一个文件」：服务端根目录里的第一个 YAML 可能是
   * config.yml 或别的插件的，它的前缀与所选目录的层级无关。
   *
   * webkitRelativePath 的第一段是所选目录自己的名字，所以 dataRoot 要先去掉
   * 这一段才是「相对所选目录」的路径：选服务端根目录时剩下 plugins/Craftorithm/，
   * 选 plugins/ 时剩下 Craftorithm/。
   */
  let level: SelectedLevel = 'unknown';
  if (usePlugins) {
    const relative = pluginsRoot.split('/').slice(1).join('/').toLowerCase();
    level = relative.startsWith('plugins/') ? 'server' : 'plugins';
  } else if (viaDirect.length > 0) {
    level = 'data';
  }

  return {
    level,
    dataRoot: usePlugins ? pluginsRoot : first ? rootName(first) : '',
    files: picked,
    yamlTotal: yaml.length,
  };
}

/** 导入顺序：物品组是全局的一份，先导入它，配方与触发器各自成页。 */
export function sortScanned(files: ScannedFile[]): ScannedFile[] {
  const order: Record<DataKind, number> = { itemPacks: 0, recipe: 1, triggers: 2, other: 3 };
  return [...files].sort((a, b) => {
    if (order[a.kind] !== order[b.kind]) return order[a.kind] - order[b.kind];
    return a.dataPath.localeCompare(b.dataPath);
  });
}
