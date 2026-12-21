// Exclusive prefix sum of workgroup totals. Each lane handles a contiguous
// run so the second pass can scatter in source order, including equal keys.
export function scanBlocks(blocks: string, finish: string) {
  return /* wgsl */ `
var<workgroup> prefixTotals:array<u32,256>;
@compute @workgroup_size(256)
fn scanBlocks(@builtin(local_invocation_index) l:u32) {
  let blocks=${blocks};
  let rows=(blocks+255u)/256u;
  let begin=l*rows;
  let end=min(blocks,begin+rows);
  var n=0u;
  for(var j=begin;j<end;j++){n+=offsets[j];}
  var s=n;
  prefixTotals[l]=s;
  for(var k=1u;k<256u;k*=2u){
    workgroupBarrier();
    if(l>=k){s+=prefixTotals[l-k];}
    workgroupBarrier();
    prefixTotals[l]=s;
  }
  if(l==255u){${finish}}
  s-=n;
  for(var j=begin;j<end;j++){
    let x=offsets[j];
    offsets[j]=s;
    s+=x;
  }
}`;
}
