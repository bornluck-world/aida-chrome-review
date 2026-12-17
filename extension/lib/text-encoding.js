/**
 * Which encoding a text file is in, from its first bytes (D652).
 *
 * UTF-8 says so by being valid, and UTF-16 by its byte order mark. The older
 * ones say nothing: a Big5, Korean or Japanese file is mostly valid GBK too,
 * as other characters. So each is read every way and the reading made of
 * characters its language really uses wins. When none is, the file is not
 * called text: wrong characters would be worse than no preview.
 *
 * No imports and nothing of the browser's: the agent uses it as well.
 */

/** The most used characters of each, which in running text are a third or more. */
const COMMON = {
  gb18030: '的一是不了在人有我他这中大来上国个到说们为子和你地出道也时年得就那要下以生会自着去之过家学对可里后小么心多天而能好都然没日于起还发成事只作当想看文无开手用主行方又如前所本见经头面公同三已老从动两长知样现将外但身些与高意进把法此实回二理美点月明其种声全工己话儿者向情部正名定女问力机给等几很业最间新什打便位因重被走电四第门相次东政海口使教西再平真听世气信北少关并内加化由却代军产入先山五太水万市眼体别处总才场师书比住员九笑性通目华报立马命张活难神数件安表原车白应路期叫死常提感金何更反合放做系计或司利受光王果亲界及今京务制解各任至清物台象记边共风战干接它许八特觉望直服毛林题建南度统色字请交爱让认算论百吃义科怎元社术结六功指思非流每青管夫连远资队跟带花快条院变联权往展该领传近留红治决周保达办运武半候七必城父强步完革深区即求品士转量空甚众技轻程告江语英基派满式李息写呢识极令黄德收脸钱党倒未持取设始版双历越史商千片容研像找友孩站广改议形委早房音火际则首单据导影失拿网香似斯专石若兵弟谁校读志飞观争究包组造落视济喜离虽坏附档',
  big5: '的一是不了在人有我他這中大來上國個到說們為子和你地出道也時年得就那要下以生會自著去之過家學對可里後小麼心多天而能好都然沒日於起還發成事只作當想看文無開手用主行方又如前所本見經頭面公同三已老從動兩長知樣現將外但身些與高意進把法此實回二理美點月明其種聲全工己話兒者向情部正名定女問力機給等幾很業最間新什打便位因重被走電四第門相次東政海口使教西再平真聽世氣信北少關並內加化由卻代軍產入先山五太水萬市眼體別處總才場師書比住員九笑性通目華報立馬命張活難神數件安表原車白應路期叫死常提感金何更反合放做系計或司利受光王果親界及今京務制解各任至清物台象記邊共風戰干接它許八特覺望直服毛林題建南度統色字請交愛讓認算論百吃義科怎元社術結六功指思非流每青管夫連遠資隊跟帶花快條院變聯權往展該領傳近留紅治決週保達辦運武半候七必城父強步完革深區即求品士轉量空甚眾技輕程告江語英基派滿式李息寫呢識極令黃德收臉錢黨倒未持取設始版雙歷越史商千片容研像找友孩站廣改議形委早房音火際則首單據導影失拿網香似斯專石若兵弟誰校讀志飛觀爭究包組造落視濟喜離雖壞附檔裡臺灣',
  shift_jis: 'のにはをたがでてとしれさいるなもかすらまりうこおきくっあそよえせだけどみわちつめやんろねひほばぶべびゃゅょごげじずぞぎぐ日本人大年一会国者出行事前見時分今中上自生方私気社合',
  'euc-kr': '이다는에의가을를하고은로지한어도사서기자리아시스인대나있그수일해정보안여부전과장라제주상만들것게없습니까요으면네세오우구국년월중성신조유경소원미치비공모동화용학위관교문물연했었되할때말또본계발개작방행',
};

// Japanese again, as older Unix files have it.
COMMON['euc-jp'] = COMMON.shift_jis;

/** Marks and full-width signs every one of these languages uses. */
const SIGNS = new Set('，。、；：？！「」『』（）《》〈〉【】“”‘’…—・ー～％／　．');

/**
 * Where each standard put its everyday characters, by first byte: GB 2312's
 * level 1, Big5's frequent 5,401, the kana and JIS level 1, the 2,350 hangul.
 * `trail` is the lowest second byte of the block.
 */
const BLOCKS = {
  gb18030: { leads: [[0xb0, 0xd7]], trail: 0xa1 },
  big5: { leads: [[0xa4, 0xc6]], trail: 0x40 },
  shift_jis: { leads: [[0x82, 0x83], [0x88, 0x98]], trail: 0x40 },
  'euc-kr': { leads: [[0xb0, 0xc8]], trail: 0xa1 },
  'euc-jp': { leads: [[0xa4, 0xa5], [0xb0, 0xcf]], trail: 0xa1 },
};

const sets = new Map();

/** An encoding's `common` and `everyday` characters, worked out when first needed. */
function setsOf(label) {
  if (!sets.has(label)) {
    const { leads, trail } = BLOCKS[label];
    const decoder = new TextDecoder(label);
    const everyday = new Set();
    for (const [from, to] of leads) {
      for (let lead = from; lead <= to; lead += 1) {
        for (let second = trail; second <= 0xfe; second += 1) {
          const ch = decoder.decode(new Uint8Array([lead, second]));
          if ([...ch].length === 1 && ch !== '�' && ch > 'ÿ') everyday.add(ch);
        }
      }
    }
    sets.set(label, { common: new Set(COMMON[label]), everyday });
  }
  return sets.get(label);
}

/** The bytes read as `label`, or null when they are not valid as it. The end may cut a character. */
function read(bytes, label) {
  try {
    return new TextDecoder(label, { fatal: true }).decode(bytes, { stream: true });
  } catch {
    return null;
  }
}

/** How much a reading looks like its language, per character: 3 at best, below 0 for ones nobody uses. */
function score(text, label) {
  const { common, everyday } = setsOf(label);
  let total = 0;
  let count = 0;
  for (const ch of text) {
    if (ch <= '\u007f') continue;
    count += 1;
    if (common.has(ch)) total += 3;
    else if (SIGNS.has(ch)) total += 1.5;
    else if (everyday.has(ch)) total += 1;
    else total -= 1;
  }
  return count ? total / count : 0;
}

/** Below this a reading is chance: some other encoding, or no text at all. */
const ENOUGH = 0.9;

/** A byte no text has: a control character that is not a tab, a line end or a page break. */
const isControl = (b) => (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0c && b !== 0x0d) || b === 0x7f;

/**
 * The encoding's label, as `TextDecoder` takes it, or null when the bytes do
 * not read as text.
 *
 * @param {Uint8Array} bytes  the file's start; a character cut at the end is fine
 */
export function textEncoding(bytes) {
  for (const [label, a, b] of [['utf-16le', 0xff, 0xfe], ['utf-16be', 0xfe, 0xff]]) {
    if (bytes[0] === a && bytes[1] === b) return read(bytes, label) === null ? null : label;
  }
  if (bytes.includes(0)) return null;
  if (read(bytes, 'utf-8') !== null) return 'utf-8';
  // Compressed or encrypted bytes soon hold a control character; text does not.
  if (bytes.some(isControl)) return null;
  let best = null;
  for (const label of Object.keys(COMMON)) {
    const text = read(bytes, label);
    if (text === null) continue;
    const points = score(text, label);
    if (points >= ENOUGH && (!best || points > best.points)) best = { label, points };
  }
  return best?.label ?? null;
}

/** How much of a blob is looked at: past a long English start, for a log's first Chinese line. */
const LOOK = 1024 * 1024;

/** `textEncoding` of a Blob. */
export async function blobEncoding(blob) {
  return textEncoding(new Uint8Array(await blob.slice(0, LOOK).arrayBuffer()));
}

/**
 * A text blob as UTF-8, which is how the panel shows all text. Converted as a
 * stream, so its size does not matter. One that is UTF-8 already, or that no
 * reading fits, keeps its bytes.
 */
export async function utf8Text(blob) {
  const type = 'text/plain;charset=utf-8';
  const label = await blobEncoding(blob);
  if (!label || label === 'utf-8') return new Blob([blob], { type });
  const stream = blob.stream().pipeThrough(new TextDecoderStream(label)).pipeThrough(new TextEncoderStream());
  return new Blob([await new Response(stream).blob()], { type });
}
