import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import JSZip from 'jszip';
import PptxModule from 'pptxgenjs';
import {parsePptx} from '../src/import/pptx.js';
import {Store} from '../src/runtime/store.js';
import {applyBatch,newDeck} from '../src/runtime/deck.js';

// Build an ordinary Office package, then exercise source XML that the local
// exporter cannot produce (aliases, layout overrides, mixed and oversized runs).
async function source(slides,customize) {
  const ppt=new (PptxModule.default||PptxModule)();
  ppt.layout='LAYOUT_WIDE';
  for(const _ of slides)ppt.addSlide();
  const zip=await JSZip.loadAsync(await ppt.write({outputType:'nodebuffer'}));
  const replace=async(name,fn)=>zip.file(name,fn(await zip.file(name).async('string')));
  for (const [i,body] of slides.entries()) await replace('ppt/slides/slide'+(i+1)+'.xml',xml=>xml.replace('</p:spTree>',body+'</p:spTree>'));
  if(customize)await customize(replace,zip);
  return zip.generateAsync({type:'nodebuffer'});
}
const xy='<a:xfrm><a:off x="952500" y="381000"/><a:ext cx="7620000" cy="1143000"/></a:xfrm>';
const run=(text,attrs='',props='')=>'<a:r><a:rPr '+attrs+'>'+props+'</a:rPr><a:t>'+text+'</a:t></a:r>';
const sp=(n,text,{ph='',frame=xy,paint='',body='<a:bodyPr/>',levels='',paragraph=''}={})=>
  '<p:sp><p:nvSpPr><p:cNvPr id="'+n+'" name="sp'+n+'"/><p:cNvSpPr/><p:nvPr>'+ph+'</p:nvPr></p:nvSpPr>'+
  '<p:spPr>'+frame+paint+'</p:spPr><p:txBody>'+body+'<a:lstStyle>'+levels+'</a:lstStyle><a:p>'+paragraph+text+'</a:p></p:txBody></p:sp>';
const solid=(rgb,mods='')=>'<a:solidFill><a:srgbClr val="'+rgb+'">'+mods+'</a:srgbClr></a:solidFill>';
async function importFile(t,buf) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'zuvo-import-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:4}));
  const store=new Store(root);
  const result=await store.importPptx(buf,{id:'result'});
  const {deck}=store.get('result');
  assert.equal(result.report.imported_elements,deck.slides.reduce((n,s)=>n+s.elements.length,0));
  assert.ok(!result.report.notes.some(n=>n.details),JSON.stringify(result.report.notes));
  return {deck,report:result.report};
}

test('PPTX import clamps at the boundary, preserves long text and reports style degradation',async t=>{
  const split=Array.from({length:502},(_,i)=>run('甲',i%2?'b="1"':'b="0"')).join('');
  const merged=Array.from({length:530},()=>run('乙')).join('')+run('末','i="1"');
  const input=await source([
    sp(2,run('巨','sz="45000"')+run('小','sz="100"'))+
    sp(3,run('甲'.repeat(19999))+run('😀段末','b="1"'))+sp(4,split)+sp(5,merged),
    sp(6,run('继续','sz="3600"'),{paint:'<a:effectLst><a:outerShdw blurRad="4762500" dist="2857500"><a:srgbClr val="000000"/></a:outerShdw></a:effectLst>'})+
    sp(7,run('柔化'),{paint:'<a:effectLst><a:softEdge rad="95250"/></a:effectLst>'}),
  ]);
  const {deck,report}=await importFile(t,input);
  assert.equal(deck.slides.length,2);
  const [large,long,varied,compact]=deck.slides[0].elements;
  assert.deepEqual(large.runs.map(r=>r.fontSize??large.fontSize),[400,4]);
  assert.equal(long.text,'甲'.repeat(19999));
  assert.equal(varied.text,'甲'.repeat(502));
  assert.equal(varied.runs,undefined);
  assert.equal(compact.runs.length,2);
  assert.equal(compact.runs[1].italic,true);
  const [shadow,soft]=deck.slides[1].elements;
  assert.equal(shadow.fontSize,48);
  assert.equal(shadow.shadow.blur,200);
  assert.equal(shadow.shadow.distance,200);
  assert.equal(soft.softEdge,10);
  assert.equal(soft.text,'柔化');
  for (const token of ['字号','20000','500 段']) assert.ok(report.notes.some(n=>n.message.includes(token)&&n.slides.includes(1)),token);
  const bad={op:'add_element',slide_id:'s',element:{type:'text',x:0,y:0,w:1,h:1,text:'bad',fontSize:401}};
  assert.throws(()=>applyBatch(newDeck(),{actor:{kind:'human',id:'a'},ops:[{op:'add_slide',slide_id:'s'},bad]}),/4\.\.400/);
});

test('PPTX resolves index-only title through layout and master, isolating slide colour overrides',async t=>{
  const master=sp(8,'',{ph:'<p:ph type="title"/>'})+sp(9,run('母版标识'));
  const layout=sp(7,'',{ph:'<p:ph type="ctrTitle" idx="3"/>',frame:'',body:'<a:bodyPr anchor="ctr"><a:normAutofit fontScale="75000"/></a:bodyPr>',
    levels:'<a:defPPr algn="r"><a:lnSpc><a:spcPts val="3600"/></a:lnSpc><a:defRPr sz="3000"><a:solidFill><a:schemeClr val="accent1"/></a:solidFill><a:ea typeface="+mj-ea"/></a:defRPr></a:defPPr>'});
  const title=sp(2,run('标题文字'),{ph:'<p:ph idx="3"/>',frame:''});
  const input=await source([title,title],async replace=>{
    await replace('ppt/slideMasters/slideMaster1.xml',x=>x.replace('</p:spTree>',master+'</p:spTree>'));
    await replace('ppt/slideLayouts/slideLayout1.xml',x=>x.replace('</p:spTree>',layout+'</p:spTree>'));
    await replace('ppt/slides/slide1.xml',x=>x.replace('<p:sld ','<p:sld showMasterSp="false" ')
      .replace('<a:masterClrMapping/>','<a:overrideClrMapping accent1="accent3"/>'));
    await replace('ppt/theme/theme1.xml',x=>x.replace(/<a:accent1>.*?<\/a:accent1>/,'<a:accent1><a:srgbClr val="125acc"/></a:accent1>')
      .replace(/<a:accent3>.*?<\/a:accent3>/,'<a:accent3><a:srgbClr val="443322"/></a:accent3>')
      .replace(/<a:accent2>.*?<\/a:accent2>/,'<a:accent2><a:srgbClr val="transparent"/></a:accent2>')
      .replace(/<a:font script="Hans" typeface="[^"]*"/,'<a:font script="Hans" typeface="微软雅黑"'));
  });
  const {deck,report}=await importFile(t,input);
  const [a,b]=deck.slides;
  assert.equal(a.elements.length,1);
  assert.equal(a.title,'标题文字');
  const h=a.elements[0];
  assert.deepEqual([h.fontFace,h.fontSize,h.color,h.align,h.valign,h.lineHeight,h.x,h.y],
    ['Microsoft YaHei',30,'443322','right','middle',1.2,100,40]);
  assert.equal(b.elements[0].locked,true);
  assert.equal(b.elements[1].color,'125ACC');
  assert.equal(deck.theme.colors.primary,'125ACC');
  assert.ok(report.notes.some(n=>n.message.includes('母版主题颜色')));
});

test('PPTX preserves gradient background, text and picture transparency without turning ordinary recolours into keys',async t=>{
  const alpha='<a:alpha val="80%"/><a:alphaMod val="50000"/><a:alphaOff val="10000"/>';
  const fill='<a:blipFill><a:blip r:embed="rPhoto"><a:alphaModFix amt="50000"/></a:blip><a:srcRect l="12500"/></a:blipFill>';
  const pic=(id,to)=>'<p:pic><p:nvPicPr><p:cNvPr id="'+id+'" name="pic'+id+'"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>'+
    '<p:blipFill><a:blip r:embed="rPhoto"><a:clrChange><a:clrFrom><a:srgbClr val="AA1122"/></a:clrFrom><a:clrTo>'+
    to+'</a:clrTo></a:clrChange></a:blip></p:blipFill><p:spPr>'+xy+'</p:spPr></p:pic>';
  const input=await source([sp(2,run('半透明','',solid('334455',alpha)),{paint:solid('CCDDFF',alpha)})+
    sp(3,run('文字在图上'),{paint:fill})+pic(4,'<a:srgbClr val="123456"/>')+
    pic(5,'<a:srgbClr val="ABCDEF"><a:alpha val="0"/></a:srgbClr>')+
    sp(6,run('透明字','',solid('333333','<a:alpha val="0"/>')))],async(replace,zip)=>{
    await replace('ppt/slides/slide1.xml',x=>x.replace('<p:spTree>','<p:bg><p:bgPr><a:gradFill><a:gsLst>'+
      '<a:gs pos="0"><a:srgbClr val="001122"/></a:gs><a:gs pos="100%"><a:srgbClr val="FFFFFF"/></a:gs>'+
      '</a:gsLst><a:lin ang="5400000"/></a:gradFill></p:bgPr></p:bg><p:spTree>'));
    await replace('ppt/slides/_rels/slide1.xml.rels',x=>x.replace('</Relationships>',
      '<Relationship Id="rPhoto" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/photo.png"/></Relationships>'));
    zip.file('ppt/media/photo.png',Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64'));
  });
  const {deck,report}=await importFile(t,input);
  const [bg,semi,image,label,recolour,key,hidden]=deck.slides[0].elements;
  assert.equal(bg.locked,true);
  assert.deepEqual(bg.fill.stops,[{color:'001122',pos:0},{color:'FFFFFF',pos:1}]);
  assert.equal(semi.opacity,.5);
  assert.equal(semi.textFill.stops[1].opacity,.5);
  assert.equal(image.opacity,.5);
  assert.equal(image.crop.l,.125);
  assert.equal(label.group,image.group);
  assert.equal(label.text,'文字在图上');
  assert.equal(recolour.transparentColor,undefined);
  assert.equal(key.transparentColor,'AA1122');
  assert.equal(hidden.textFill,'none');
  assert.ok(report.notes.some(n=>n.message.includes('图片颜色替换')));
});

test('invalid page dimensions fail before materializing a presentation',async()=>{
  const buf=await source([sp(2,run('标题'))],replace=>replace('ppt/presentation.xml',x=>x.replace('<p:sldSz cx="12192000"','<p:sldSz cx="0"')));
  await assert.rejects(parsePptx(buf),e=>e.code==='INVALID' && /页面尺寸/.test(e.message));
});
test('PPTX drawings use local coordinates, rotated lines and explicit VML previews without executing OLE',async t=>{
  const frame=(id,kind,data)=>'<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="'+id+'" name="Test"/></p:nvGraphicFramePr><p:xfrm><a:off x="952500" y="381000"/><a:ext cx="7620000" cy="1143000"/></p:xfrm><a:graphic><a:graphicData uri="urn:test/'+kind+'">'+data+'</a:graphicData></a:graphic></p:graphicFrame>';
  const line='<p:cxnSp><p:spPr>'+xy.replace('<a:xfrm>','<a:xfrm rot="5400000">')+'<a:prstGeom prst="line"/><a:ln w="9525">'+solid('223344')+'</a:ln></p:spPr></p:cxnSp>';
  const sourceXml=frame(8,'diagram','<dgm:relIds r:dm="smart"/>')+frame(9,'ole','<p:oleObj spid="formula"><p:embed/></p:oleObj>')+line;
  const rel=(id,type,target)=>'<Relationship Id="'+id+'" Type="urn:test/'+type+'" Target="'+target+'"/>';
  const input=await source([sourceXml],async(replace,zip)=>{
    await replace('ppt/slides/_rels/slide1.xml.rels',s=>s.replace('</Relationships>',rel('smart','diagramData','../diagrams/data1.xml')+rel('cache','diagramDrawing','../diagrams/drawing1.xml')+rel('legacy','vmlDrawing','../drawings/vml1.vml')+'</Relationships>'));
    zip.file('ppt/diagrams/data1.xml','<dgm:dataModel><dsp:dataModelExt relId="cache"/></dgm:dataModel>');
    zip.file('ppt/diagrams/drawing1.xml','<dsp:drawing><dsp:spTree>'+sp(11,run('节点 A'))+sp(12,run('节点 B'))+'</dsp:spTree></dsp:drawing>');
    zip.file('ppt/drawings/vml1.vml','<xml><v:shape id="formula"><v:imagedata o:relid="preview"/></v:shape></xml>');
    zip.file('ppt/drawings/_rels/vml1.vml.rels','<Relationships>'+rel('preview','image','../media/preview.png')+'</Relationships>');
    zip.file('ppt/media/preview.png',Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64'));
    zip.file('ppt/embeddings/opaque.bin','must not import this');
  });
  const {deck,report}=await importFile(t,input);
  const [a,b,preview,link]=deck.slides[0].elements;
  assert.equal(a.text,'节点 A');assert.equal(a.x,200);
  assert.ok(a.group && b.group===a.group);
  assert.equal(preview.type,'image');assert.match(preview.src,/preview.*png/);
  assert.equal(link.rot,90);
  assert.ok(report.notes.some(n=>n.message.includes('静态预览')));
});

test('PPTX scatter with nonmatching X axes retains each coordinate in an editable table',async t=>{
  const content='<p:graphicFrame><p:xfrm><a:off x="0" y="0"/><a:ext cx="1000000" cy="1000000"/></p:xfrm><a:graphic><a:graphicData uri="urn:test/chart"><c:chart r:id="chart"/></a:graphicData></a:graphic></p:graphicFrame>';
  const point=(x,y)=>'<c:ser><c:xVal><c:numLit><c:pt idx="0"><c:v>'+x+'</c:v></c:pt></c:numLit></c:xVal><c:yVal><c:numLit><c:pt idx="0"><c:v>'+y+'</c:v></c:pt></c:numLit></c:yVal></c:ser>';
  const input=await source([content],async(replace,zip)=>{
    await replace('ppt/slides/_rels/slide1.xml.rels',s=>s.replace('</Relationships>','<Relationship Id="chart" Type="urn:test/chart" Target="../charts/chart1.xml"/></Relationships>'));
    zip.file('ppt/charts/chart1.xml','<c:chartSpace><c:chart><c:plotArea><c:scatterChart>'+point('0.7','2.7')+point('7.0','7.2')+'</c:scatterChart></c:plotArea></c:chart></c:chartSpace>');
  });
  const {deck,report}=await importFile(t,input);
  const item=deck.slides[0].elements[0];
  assert.equal(item.type,'table');
  assert.deepEqual(item.rows.slice(1).map(row=>row.slice(1)),[['0.7','2.7'],['7.0','7.2']]);
  assert.equal(report.tables,1);
});
