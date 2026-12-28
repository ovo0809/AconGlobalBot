export interface InsuranceSpeechInspection {terms:string[];amounts:string[];periods:string[];warnings:string[];suggestion:string;disputed:boolean}
type Located={start:number;end:number;value:string};

const TERM_PATTERNS:Array<[RegExp,string]>=[
  [/(?<![A-Za-z])i\s+u\s+l(?![A-Za-z])/gi,'IUL（指数型万能寿险）'],
  [/(?<![A-Za-z])iul(?![A-Za-z])/gi,'IUL（指数型万能寿险）'],
  [/(?<![A-Za-z])l\s+t\s+c(?![A-Za-z])/gi,'LTC（长期护理保险）'],
  [/(?<![A-Za-z])ltc(?![A-Za-z])/gi,'LTC（长期护理保险）'],
  [/(?<![A-Za-z])d\s+i(?![A-Za-z])/gi,'DI（伤残收入保险）'],
  [/(?<![A-Za-z])di(?![A-Za-z])/gi,'DI（伤残收入保险）'],
  [/(?<![A-Za-z])annuit(?:y|ies)(?![A-Za-z])/gi,'年金（Annuity）'],
  [/(?<![A-Za-z])premiums?(?![A-Za-z])/gi,'保费（Premium）'],
  [/(?<![A-Za-z])term[ -]+life(?: insurance)?(?![A-Za-z])/gi,'定期寿险（Term Life）'],
  [/(?<![A-Za-z])whole[ -]+life(?: insurance)?(?![A-Za-z])/gi,'终身寿险（Whole Life）'],
  [/(?<![A-Za-z])long[ -]+term[ -]+care(?: insurance)?(?![A-Za-z])/gi,'长期护理保险（Long-Term Care）'],
  [/(?<![A-Za-z])disability[ -]+income(?: insurance)?(?![A-Za-z])/gi,'伤残收入保险（Disability Income）'],
  [/年金/g,'年金（Annuity）'],[/保[费費]/g,'保费（Premium）'],[/(?:长期护理|長期照護)(?:保险|保險)?/g,'长期护理保险（Long-Term Care）'],
];
const DIGITS:Record<string,number>={零:0,〇:0,一:1,二:2,两:2,兩:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
const SMALL:Record<string,number>={zero:0,one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,eleven:11,twelve:12,thirteen:13,fourteen:14,fifteen:15,sixteen:16,seventeen:17,eighteen:18,nineteen:19,twenty:20,thirty:30,forty:40,fifty:50,sixty:60,seventy:70,eighty:80,ninety:90};
const WORD='(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|and)';
const WORD_SEQUENCE=`${WORD}(?:[ -]+${WORD}){0,24}`;
// Spoken amounts are short. Bounds prevent malformed dictation such as
// thousands of comma-separated digits from causing quadratic backtracking.
const LOOSE_ARABIC=String.raw`(?<!\d)(?<!\d[.,])-?\d[\d,]{0,63}(?:\.\d{1,16})?(?!\d|[.,]\d)(?:\s*[万萬])?`;
const CHINESE='[负負零〇一二两兩三四五六七八九十百千万萬亿億点點]+';
const DOLLAR_PREFIX=new RegExp(`\\$\\s*(${LOOSE_ARABIC})`,'g');
const USD_SUFFIX=new RegExp(`(${LOOSE_ARABIC}|${CHINESE})\\s*(?:美元|(?<![A-Za-z])USD(?![A-Za-z])|dollars?(?![A-Za-z]))`,'gi');
const USD_PREFIX=new RegExp(`(?:美元|(?<![A-Za-z])USD(?![A-Za-z]))\\s*(${LOOSE_ARABIC}|${CHINESE})`,'gi');
const ENGLISH_DOLLARS=new RegExp(`(?<![A-Za-z])(${WORD_SEQUENCE})\\s+(?:US\\s+)?dollars?(?![A-Za-z])`,'gi');
const FOREIGN_CURRENCY=new RegExp(`(?:${LOOSE_ARABIC}|${CHINESE})\\s*(?:人民币|CNY|¥|￥|欧元|EUR|€|英镑|GBP|£|日元|JPY|円)|(?:人民币|CNY|¥|￥|欧元|EUR|€|英镑|GBP|£|日元|JPY|円)\\s*(?:${LOOSE_ARABIC}|${CHINESE})`,'gi');
const UNCLEAR_YUAN=new RegExp(`(?:${LOOSE_ARABIC}|${CHINESE})\\s*(?<!美)元(?![A-Za-z])`,'g');
const ENGLISH_PAYMENT_YEARS=new RegExp(`(?<![A-Za-z])(?:pay|paying|premium[ -]+period(?:[ -]+of)?)[ -]+(?:for[ -]+)?(${WORD_SEQUENCE}|\\d+)[ -]+years?(?![A-Za-z])`,'gi');

function unique(found:Located[]){const seen=new Set<string>();return found.sort((a,b)=>a.start-b.start||a.end-b.end).flatMap(item=>seen.has(item.value)?[]:(seen.add(item.value),[item.value]));}
function overlaps(found:Located[],start:number,end:number){return found.some(item=>start<item.end&&end>item.start);}
function normalizeChinese(value:string){return value.replace(/負/g,'负').replace(/兩/g,'两').replace(/萬/g,'万').replace(/億/g,'亿').replace(/點/g,'点');}

function scaleDecimal(raw:string,scale:number):string|undefined{
  const source=raw.trim(),match=/^(-?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$/.exec(source);if(!match)return;
  const sign=match[1],integer=match[2].replace(/,/g,''),fraction=match[3]??'';
  if(!scale)return `${sign}${integer.replace(/^0+(?=\d)/,'')}${fraction?`.${fraction}`:''}`;
  const product=BigInt(`${integer}${fraction}`)*BigInt(scale),places=fraction.length,digits=product.toString().padStart(places+1,'0');
  const whole=places?digits.slice(0,-places):digits,decimal=places?digits.slice(-places).replace(/0+$/,''):'';
  return `${sign}${whole.replace(/^0+(?=\d)/,'')}${decimal?`.${decimal}`:''}`;
}

function chineseInteger(source:string):number|undefined{
  if(!source)return;
  if(!/[十百千万亿]/.test(source))return Array.from(source).every(char=>char in DIGITS)?Number(Array.from(source).map(char=>DIGITS[char]).join('')):undefined;
  const colloquial=/^([一二两三四五六七八九])([万千百])([一二两三四五六七八九])$/.exec(source);
  if(colloquial){const high={万:10_000,千:1_000,百:100}[colloquial[2]]!;return DIGITS[colloquial[1]]*high+DIGITS[colloquial[3]]*(high/10);}
  let total=0,section=0,digit=0;
  for(const char of source){
    if(char in DIGITS){digit=DIGITS[char];continue;}
    const unit={十:10,百:100,千:1_000,万:10_000,亿:100_000_000}[char];if(!unit)return;
    if(unit<10_000){section+=(digit||1)*unit;digit=0;}else{section+=digit;total+=section*unit;section=0;digit=0;}
  }
  return total+section+digit;
}

function chineseAmount(raw:string):string|undefined{
  let source=normalizeChinese(raw),sign='';if(source.startsWith('负')){sign='-';source=source.slice(1);}
  const magnitude=source.endsWith('万');if(magnitude)source=source.slice(0,-1);
  const parts=source.split('点');if(parts.length>2)return;
  const integer=chineseInteger(parts[0]);if(integer===undefined||!Number.isSafeInteger(integer))return;
  const fraction=parts[1];
  if(fraction!==undefined&&(!fraction||!Array.from(fraction).every(char=>char in DIGITS)))return;
  const fractional=fraction?'.'+Array.from(fraction).map(char=>DIGITS[char]).join(''):'';
  return scaleDecimal(sign+integer+fractional,magnitude?10_000:0);
}

function below100(words:string[]):number|undefined{
  if(words.length===1&&words[0] in SMALL)return SMALL[words[0]];
  if(words.length===2&&SMALL[words[0]]>=20&&SMALL[words[0]]%10===0&&SMALL[words[1]]>0&&SMALL[words[1]]<10)return SMALL[words[0]]+SMALL[words[1]];
}
function below1000(words:string[]):number|undefined{
  const hundred=words.indexOf('hundred');
  if(hundred<0)return below100(words);
  if(hundred!==1||!(words[0] in SMALL)||SMALL[words[0]]<1||SMALL[words[0]]>9)return;
  const tail=words.slice(2),remainder=tail.length?below100(tail):0;return remainder===undefined?undefined:SMALL[words[0]]*100+remainder;
}
function englishAmount(raw:string):string|undefined{
  const words=raw.toLowerCase().replace(/-/g,' ').split(/\s+/).filter(word=>word&&word!=='and');if(!words.length)return;
  if(words.at(-1)==='hundred'){
    const hundreds=below100(words.slice(0,-1));if(hundreds!==undefined&&hundreds>0)return String(hundreds*100);
  }
  const thousand=words.indexOf('thousand');if(thousand<0){const value=below1000(words);return value===undefined?undefined:String(value);}
  if(thousand!==words.lastIndexOf('thousand'))return;
  const high=below1000(words.slice(0,thousand)),tail=words.slice(thousand+1),low=tail.length?below1000(tail):0;
  return high===undefined||low===undefined?undefined:String(high*1_000+low);
}

function termMatches(text:string){const found:Located[]=[];for(const [pattern,value] of TERM_PATTERNS)for(const match of text.matchAll(pattern))found.push({start:match.index,end:match.index+match[0].length,value});return unique(found);}

function amountMatches(text:string,warnings:string[]){
  const found:Located[]=[];const invalid:string[]=[];
  const add=(start:number,end:number,raw:string,value:string|undefined)=>{if(!value){invalid.push(raw);return;}if(!overlaps(found,start,end))found.push({start,end,value:`${value} USD`});};
  const parseToken=(raw:string)=>/^-?\d/.test(raw.trim())?scaleDecimal(raw.replace(/[万萬]\s*$/,''),/[万萬]\s*$/.test(raw)?10_000:0):chineseAmount(raw);
  for(const match of text.matchAll(DOLLAR_PREFIX)){
    if(/(?<![a-z])(?:CAD|HK|CA|AU|NZ|SG|NT|C|A|S)$/i.test(text.slice(0,match.index))&&!/US$/i.test(text.slice(0,match.index))){
      invalid.push(match[0]);continue;
    }
    const prefix=text.slice(Math.max(0,match.index-4),match.index).match(/([十百千万萬亿億\d.,]+\s*)$/)?.[1];
    if(prefix){invalid.push(`${prefix}${match[0]}`);continue;}
    add(match.index,match.index+match[0].length,match[0],parseToken(match[1]));
  }
  for(const match of text.matchAll(USD_SUFFIX))add(match.index,match.index+match[0].length,match[0],parseToken(match[1]));
  for(const match of text.matchAll(USD_PREFIX))add(match.index,match.index+match[0].length,match[0],parseToken(match[1]));
  for(const match of text.matchAll(ENGLISH_DOLLARS))add(match.index,match.index+match[0].length,match[0],englishAmount(match[1]));
  for(const raw of new Set(invalid))warnings.push(`检测到无法可靠解析的美元金额“${raw}”，请回听原录音。`);
  const foreign=new Set<string>();
  for(const match of text.matchAll(FOREIGN_CURRENCY))foreign.add(match[0]);
  for(const match of text.matchAll(UNCLEAR_YUAN))foreign.add(match[0]);
  for(const raw of foreign)warnings.push(`检测到非 USD 或币种不明确的金额“${raw}”，保留原话并请人工核对。`);
  return unique(found);
}

function periodMatches(text:string){
  const found:Located[]=[];const add=(pattern:RegExp,value:string)=>{for(const match of text.matchAll(pattern))found.push({start:match.index,end:match.index+match[0].length,value});};
  add(/每\s*(?:个|個)?\s*月(?:缴|繳|付)?|月(?:缴|繳|付)|(?<![A-Za-z])(?:per[ -]+month|monthly)(?![A-Za-z])/gi,'每月');
  add(/每\s*(?:个|個)?\s*季(?:度)?(?:缴|繳|付)?|季(?:缴|繳|付)|季度付|(?<![A-Za-z])(?:per[ -]+quarter|quarterly)(?![A-Za-z])/gi,'每季度');
  add(/每\s*(?:个|個)?\s*半年(?:缴|繳|付)?|半年(?:一次|缴|繳|付)|(?<![A-Za-z])semi[ -]?annual(?:ly)?(?![A-Za-z])/gi,'每半年');
  add(/每\s*(?:一)?年(?:缴|繳|付)?|(?<!半)年(?:缴|繳|付)|(?<![A-Za-z])(?<!semi[ -])(?:per[ -]+year|annual(?:ly)?|yearly)(?![A-Za-z])/gi,'每年');
  add(/一次性|趸交|躉交|(?<![A-Za-z])(?:lump[ -]+sum|single[ -]+premium)(?![A-Za-z])/gi,'一次性');
  for(const match of text.matchAll(/(?:缴费|繳費)\s*([零〇一二两兩三四五六七八九十百千万萬亿億]+|\d+)\s*年/g)){const years=/^\d+$/.test(match[1])?scaleDecimal(match[1],0):chineseAmount(match[1]);if(years)found.push({start:match.index,end:match.index+match[0].length,value:`缴费 ${years} 年`});}
  for(const match of text.matchAll(ENGLISH_PAYMENT_YEARS)){const years=scaleDecimal(match[1],0)??englishAmount(match[1]);if(years)found.push({start:match.index,end:match.index+match[0].length,value:`缴费 ${years} 年`});}
  return unique(found);
}

export function inspectInsuranceSpeech(text:string):InsuranceSpeechInspection{
  const warnings:string[]=[],terms=termMatches(text),amounts=amountMatches(text,warnings),periods=periodMatches(text),cadence=periods.filter(value=>['每月','每季度','每半年','每年','一次性'].includes(value));
  if(amounts.length&&/^(?:如果|假如|举例|例如|假设|what if|suppose)|[?？]/i.test(text.trim()))warnings.push('这句话可能是在举例或提问，请勿直接当成客户承诺。');
  if(amounts.length&&!cadence.length)warnings.push('检测到 USD 金额但未找到明确缴费周期，请回听原录音并人工核对。');
  if(cadence.length>1)warnings.push(`检测到多个缴费周期，请人工核对：${cadence.join('、')}。`);
  const disputed=/(?:不是|改成|更正|纠正|應該是|应该是|rather than|instead of|correction|\bnot\b)/i.test(text);
  if(disputed&&amounts.length)warnings.push('检测到金额更正或对比。请回听并核对最终数值，原文中的金额可能已被否定。');
  if(/(?:不买|不要|不考虑|沒有[^，。；;]{0,6}(?:保險|保單|安排)|没有[^，。；;]{0,6}(?:保险|保单|安排)|不想说|拒绝回答|並非|并非|never\b|\bno\s+(?:insurance|policy|coverage)|\bnot\s+(?:buying|interested|insured))/i.test(text))warnings.push('检测到否定或拒答表达，请勿把相关内容当作肯定安排。');
  const suggestion=text.replace(/(?<![A-Za-z])i\s+u\s+l(?![A-Za-z])/gi,'IUL').replace(/(?<![A-Za-z])l\s+t\s+c(?![A-Za-z])/gi,'LTC').replace(/(?<![A-Za-z])d\s+i(?![A-Za-z])/gi,'DI');
  return {terms,amounts,periods,warnings,suggestion,disputed};
}
