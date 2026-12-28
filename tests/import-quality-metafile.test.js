import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import PptxModule from 'pptxgenjs';
import {metafilePreview, METAFILE_LIMITS} from '../src/import/metafile.js';
import {parsePptx,importLimits} from '../src/import/pptx.js';
import {parseXml} from '../src/runtime/extract.js';

const words=(...list)=>{
  const b=Buffer.alloc(2*list.length);
  list.forEach((x,i)=>b.writeUInt16LE(x&65535,2*i));return b;
};
function meta(type,...params) {
  const data=Buffer.concat([Buffer.alloc(6),...params]);
  data.writeUInt32LE(data.length/2);data.writeUInt16LE(type,4);
  return data;
}
function wmf(...records) {
  const header=words(1,9,0x300,0,0,4,0,0,0);
  const bytes=Buffer.concat([header,meta(0x20c,words(96,320)),...records,meta(0)]);
  bytes.writeUInt32LE(bytes.length/2,6);
  return bytes;
}
const sequence=text=>{
  const label=Buffer.from(text,'ascii'),font=Buffer.alloc(50);
  font.writeInt16LE(-36);font.writeUInt16LE(700,8);font.write('Times New Roman',18);
  return wmf(
    meta(0x626,words(15,16),Buffer.from('<script>bad()</script>')),
    meta(0x12e,words(25)),meta(0x214,words(66,12)),
    meta(0x2fb,font),meta(0x12d,words(0)),
    meta(0xa32,words(0,0,label.length,0),label,Buffer.alloc(label.length%2),words(...Array(label.length).fill(29))),
    meta(0x214,words(10,8)),meta(0x213,words(10,200)));
};
function emf() {
  function rec(id,...ints) {
    const r=Buffer.alloc(8+ints.length*4);r.writeUInt32LE(id);r.writeUInt32LE(r.length,4);
    ints.forEach((n,i)=>r.writeInt32LE(n,8+i*4));return r;
  }
  const header=rec(1,...Array(20).fill(0));header.writeInt32LE(119,16);header.writeInt32LE(99,20);
  header.writeUInt32LE(0x464d4520,40);
  const bytes=Buffer.concat([header,rec(10,510,293),rec(9,120,100),rec(39,1,0,0x123456,0),
    rec(37,1),rec(42,535,295,598,358),rec(14,0,0,20)]);
  bytes.writeUInt32LE(bytes.length,48);
  return bytes;
}

test('WMF only emits escaped text and bounded primitives, preserving Equation baseline and advances',()=>{
  const svg=metafilePreview(sequence('A<B & C>'),'wmf').bytes.toString();
  assert.match(svg,/font-family="Times New Roman, serif" font-size="36"/);
  assert.match(svg,/x="12 41 70 99 128 157 186 215" y="66"/);
  assert.match(svg,/A&lt;B &amp; C&gt;/);
  assert.match(svg,/M8 10L200 10/);
  assert.doesNotMatch(svg,/script|foreignObject|href=|<!|bad\(\)/i);
  const injection=metafilePreview(sequence('</text><script>alert(1)</script>'),'wmf').bytes.toString();
  assert.doesNotMatch(injection,/<script/i);
  assert.equal(parseXml(injection).children[0].name,'svg');
});

test('EMF maps translated coordinates at pixel scale without an explicit viewport',()=>{
  const svg=metafilePreview(emf(),'emf').bytes.toString();
  assert.match(svg,/viewBox="0 0 120 100"/);
  assert.match(svg,/<ellipse .*fill="#563412".*matrix\(1 0 0 1 -510 -293\)/);
});

test('unsupported or oversized drawing records, incomplete frames and expired time budgets stop safely',()=>{
  const malformed=sequence('OK');malformed.writeUInt32LE(0xffffffff,18);
  assert.throws(()=>metafilePreview(malformed,'wmf'));
  assert.throws(()=>metafilePreview(wmf(meta(0x626,words(15,0))),'wmf'));
  assert.throws(()=>metafilePreview(wmf(meta(0x324,words(65535))),'wmf'));
  assert.throws(()=>metafilePreview(sequence('A'),'wmf',{deadline:0}));
  assert.throws(()=>metafilePreview(emf(),'emf',{signal:AbortSignal.abort()}));
  assert.throws(()=>metafilePreview(Buffer.alloc(METAFILE_LIMITS.bytes+1),'emf'));
  const large=emf();large.writeInt32LE(2000000,16);
  assert.throws(()=>metafilePreview(large,'emf'));
});

test('DIB RGB source-copy data is reconstructed as a new PNG, with untrusted encoded payloads rejected',()=>{
  const dib=Buffer.alloc(44);
  dib.writeUInt32LE(40);dib.writeInt32LE(1,4);dib.writeInt32LE(1,8);
  dib.writeUInt16LE(1,12);dib.writeUInt16LE(24,14);dib[42]=255;
  const picture=()=>wmf(meta(0xb41,words(32,204,1,1,0,0,96,320,0,0),dib));
  assert.match(metafilePreview(picture(),'wmf').bytes.toString(),/href="data:image\/png;base64,iVBOR/);
  dib.writeUInt32LE(5,16);
  assert.throws(()=>metafilePreview(picture(),'wmf'));
});

test('ordinary image relationships share one safe in-package preview, unconvertible vectors cannot poison the draft',async()=>{
  const ppt=new (PptxModule.default||PptxModule)();
  ppt.addSlide().addText('Keep me',{x:0,y:0,w:5,h:1});
  const zip=await JSZip.loadAsync(await ppt.write({outputType:'nodebuffer'}));
  const items=[['good.wmf',sequence('m+n')],['box.emf',emf()],['bad.wmf',Buffer.alloc(55)]];
  const slide='ppt/slides/slide1.xml',rels='ppt/slides/_rels/slide1.xml.rels';
  const xml=await zip.file(slide).async('string'),links=await zip.file(rels).async('string');
  const pictures=[0,1,2,0].map((idx,i)=>'<p:pic><p:nvPicPr><p:cNvPr id="'+(i+3)+'" name="equation"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>'+
    '<p:blipFill><a:blip r:embed="vec'+idx+'"/></p:blipFill><p:spPr><a:xfrm><a:off x="100" y="100"/>'+
    '<a:ext cx="762000" cy="228600"/></a:xfrm></p:spPr></p:pic>');
  zip.file(slide,xml.replace('</p:spTree>',pictures.join('')+'</p:spTree>'));
  zip.file(rels,links.replace('</Relationships>',items.map(([name],i)=>
    '<Relationship Id="vec'+i+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/'+name+'"/>').join('')+'</Relationships>'));
  for(const [name,bytes] of items)zip.file('ppt/media/'+name,bytes);
  zip.file('ppt/media/zuvo-metafile-1.svg','<svg onload="bad()"/>');
  const file=await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
  const parsed=await parsePptx(file);
  const pics=parsed.slides[0].elements.filter(e=>e.type==='image');
  assert.equal(pics.length,3);
  assert.equal(pics[0].media,pics[2].media);
  assert.equal(parsed.media.size,2);
  for(const [name,bytes] of parsed.media){
    assert.match(name,/\.svg$/);
    assert.match(bytes.toString(),/^<svg /);
    assert.doesNotMatch(bytes.toString(),/onload=|bad\(\)/i);
  }
  assert.equal(parsed.report.images,3);
  assert.equal(parsed.report.elements,4);
  assert.ok(parsed.report.notes.some(n=>/WMF.*跳过/.test(n.message)&&n.slides.includes(1)));
  const capped=await parsePptx(file,{limits:{...importLimits(),media_bytes:32}});
  assert.equal(capped.media.size,0);
  assert.equal(capped.slides[0].elements[0].text,'Keep me');
  assert.ok(capped.report.notes.some(n=>/限制/.test(n.message)));
});
