import type { KnowledgeContext } from './knowledge';
import { safeDriveSourceUrl, safeMaterialSourceUrl } from './knowledge-public';

/** Select the customer's question without attaching adjacent personal disclosures. */
export function customerQuestion(text:string):string|null {
  const questions:string[]=[];
  for(const sentence of text.split(/(?<=[。？！?!\n])/u)){
    const part=sentence.trim().split(/(?:我(?:还)?想问(?:一下)?|请问)[，,：:\s]*/u).at(-1)!;
    if(!part || /^(?:为什么问这个|我想找顾问|还要多久|可以结束了)[？?。]*$/.test(part))continue;
    if(/[?？]$/.test(part)||/(?:该找谁|找谁询价|怎么(?:算|收费|询价|比较)|如何(?:估算|收费|询价)|要考虑哪些费用|问清哪些项目)/.test(part)
       ||(part!==sentence.trim()&&!/^(不知道|不确定)/.test(part)))questions.push(part);
  }
  return questions.join('')||null;
}

const home=/居家|在家|上门|到家|请人|护工|到府|夜班|整夜|夜间照护|夜间照看/;
const facility=/机构|护理院|养老院|养老社区/;
const homeItems:[RegExp,string][]=[
  [/每周.{0,8}(?:小时|时长|工时)|小时.{0,3}周/,'每周服务总小时数'],
  [/每小时|小时单价|按小时/,'小时单价'],
  [/所在城市|当地城市|不同城市/,'当地服务区域的价格'],
  [/最低(?:服务)?(?:时长|小时|工时)|起订时长|起步时长/,'每次最低服务时长'],
  [/夜班|夜间.{0,4}加[价费]|夜间附加/,'夜班怎么计费'],[/周末/,'周末是否加费'],
  [/节假日|假日加/,'节假日是否加费'],[/交通费|里程费/,'交通费'],[/取消费/,'取消费'],
];
const facilityItems:[RegExp,string][]=[
  [/辅助生活.{0,10}专业护理/,'辅助生活和专业护理各自的服务范围'],
  [/房型|半私人房|双人房/,'不同房型的费用'],
  [/住宿|房费/,'住宿'],[/护理等级|照护等级|护理级别/,'护理等级'],[/餐费|膳食|伙食/,'餐费'],
  [/额外服务|额外照护|额外护理|附加服务/,'额外服务费'],[/入住费/,'入住费'],
];

/** In mock mode, only map reviewed text to neutral questions to ask a provider.
 * Never quote arbitrary source prose, prices, policy promises or identifiers. */
export function answerCustomerQuestion(question:string,knowledge?:KnowledgeContext):{text:string;refs:string[];supported:boolean;answered:boolean}{
  const askHome=home.test(question),askFacility=facility.test(question);
  if(!(askHome||askFacility)||!/(护理|照护|看护|护工|养老院|照看|生活不能自理|请人.{0,12}(上门|帮忙))/.test(question)||!/(询价|费用|预算|价格|收费|多少钱|花费|计费|问清哪些项目)/.test(question)
    ||/理赔|给付|赔付|保费|报销|承保|推荐|买哪/.test(question)){
    return {text:'这个问题我先记下了，目前没有足够依据给出可靠结论，请顾问结合您的情况核实后答复。',refs:[],supported:false,answered:false};
  }
  const atHome=new Set<string>(),inFacility=new Set<string>(),refs:string[]=[];
  for(const source of knowledge?.sources??[]){
    if(source.reviewStatus!=='reference_only'||!(safeDriveSourceUrl(source)||safeMaterialSourceUrl(source)))continue;
    const previous=atHome.size+inFacility.size;
    for(const sentence of source.excerpt.split(/[。！？\n；]/u)){
      if(!/(?:照护|护理|护工|养老院|看护|照看)/.test(sentence))continue;
      if(askHome&&home.test(sentence))for(const [pattern,item] of homeItems)if(pattern.test(sentence))atHome.add(item);
      if(askFacility&&facility.test(sentence))for(const [pattern,item] of facilityItems)if(pattern.test(sentence))inFacility.add(item);
    }
    if(atHome.size+inFacility.size>previous)refs.push(source.id);
  }
  const parts:string[]=[];
  if(askHome){
    const duration=question.match(/(?:每天|白天)?(?:[一二两三四五六七八九十]+|\d+)个?小时/)?.[0];
    if(/整夜|夜里|夜间|晚上/.test(question)&&/白天|小时|对比|相比/.test(question)){
      parts.push((duration?'白天请人来'+duration.replace(/^(每天|白天)/,''):'白天短时照护')+'可以先找当地居家照护服务商，问每次上门的总价。整夜照看请找能排夜班的服务商，分别问清全程醒着照看和可休息值守的覆盖时间、总价。');
    }else if(/整夜|夜里|夜间|晚上/.test(question))parts.push('整夜照看可以先找能排夜班的居家照护服务商，问清值守方式、覆盖时间和每晚总价。');
    else parts.push('居家照护可以请当地服务商按每次时长和每周次数列出人工费。');
    if(atHome.size)parts.push('再核对'+[...atHome].join('、')+'。');
  }
  if(askFacility)parts.push('护理机构请直接找入住负责人，问基础月费包含什么、哪些另收。'+
    (inFacility.size?'请对方分项列明'+[...inFacility].join('、')+'。':''));
  parts.push('用同样的照护需求折成月总额再比较，实际价格以当地书面报价为准。');
  return {text:parts.join(''),refs,supported:refs.length>0,answered:true};
}
