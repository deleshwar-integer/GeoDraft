import type { Point2 } from '../../../shared/lib/geo-math';

export const sub = (a: Point2,b: Point2): Point2 => [a[0]-b[0],a[1]-b[1]];
export const dot = (a: Point2,b: Point2) => a[0]*b[0]+a[1]*b[1];
export const cross = (a: Point2,b: Point2) => a[0]*b[1]-a[1]*b[0];
export const norm = (a: Point2) => Math.hypot(...a);

export function selfCrosses(points:Point2[]) {
  for(let i=1;i<points.length;i++) for(let j=i+2;j<points.length;j++){
    const a=points[i-1],b=points[i],c=points[j-1],d=points[j];
    if(Math.max(a[0],b[0])<Math.min(c[0],d[0])-1e-8||Math.max(c[0],d[0])<Math.min(a[0],b[0])-1e-8
      ||Math.max(a[1],b[1])<Math.min(c[1],d[1])-1e-8||Math.max(c[1],d[1])<Math.min(a[1],b[1])-1e-8) continue;
    const u=sub(b,a),v=sub(d,c),w=sub(c,a),det=cross(u,v);
    if(Math.abs(det)<1e-10){ if(Math.abs(cross(w,u))<1e-8) return true; continue; }
    const t=cross(w,v)/det,s=cross(w,u)/det;
    if(t>=-1e-8&&t<=1+1e-8&&s>=-1e-8&&s<=1+1e-8) return true;
  }
  return false;
}

/** Cut out every loop where the path crosses itself, which leaves one simple path between its ends. */
export function trimOffsetLoops(input:Point2[]) {
  let points=input;
  for(let pass=0;pass<input.length;pass++){
    let trimmed=false;
    outer: for(let i=1;i<points.length;i++)for(let j=i+2;j<points.length;j++){
      const a=points[i-1],b=points[i],c=points[j-1],d=points[j];
      const u=sub(b,a),v=sub(d,c),det=cross(u,v);
      if(Math.abs(det)<1e-10)continue;
      const w=sub(c,a),t=cross(w,v)/det,q=cross(w,u)/det;
      if(t<0||t>1||q<0||q>1)continue;
      const joint:Point2=[a[0]+t*u[0],a[1]+t*u[1]];
      points=[...points.slice(0,i),joint,...points.slice(j)].filter((p,k,list)=>!k||norm(sub(p,list[k-1]))>1e-7);
      trimmed=true;break outer;
    }
    if(!trimmed)break;
  }
  return points;
}
