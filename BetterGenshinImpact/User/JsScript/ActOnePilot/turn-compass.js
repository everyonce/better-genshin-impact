// The view cone is a translucent 90-degree sector on the fixed minimap.
// Subtract two original images taken during a stationary turn. Roads and
// buildings cancel, leaving light where the cone arrived and dark where
// it left. This gives an independent check on an inconsistent compass.
(function(root){
    'use strict';

    // Measure the fraction of changed pixels along each radius. The
    // inner 18px contain the avatar. Stop before the map becomes translucent.
    function spokeChanges(before,after,cv){
        const items=[];
        function keep(x){items.push(x);return x;}
        function input(x){return keep(cv.InputArray.create(x));}
        function output(x){return keep(cv.OutputArray.create(x));}
        function rays(image){
            const map=image;
            if(map.width!==212||map.height!==212)throw Error('Expected the native minimap crop');
            const gray=keep(new cv.Mat()),polar=keep(new cv.Mat());
            cv.Cv2.cvtColor(input(map),output(gray),cv.ColorConversionCodes.BGR2GRAY,0);
            cv.Cv2.warpPolar(input(gray),output(polar),new cv.Size(68,360),new cv.Point2f(106,106),
                68,cv.InterpolationFlags.Nearest,cv.WarpPolarMode.Linear);
            return keep(polar.colRange(18,68));
        }
        function density(a,b){
            const difference=keep(keep(a.subtract(b)).toMat());
            const mask=keep(difference.inRange(new cv.Scalar(8),new cv.Scalar(255)));
            const sums=keep(mask.reduce(cv.ReduceDimension.Column,cv.ReduceTypes.Sum,4)); // CV_32S
            // Read the reduced vector in one call across the script boundary.
            const values=String(sums.dump(cv.FormatType.CSV)).trim().split(/[\s,]+/).map(Number);
            if(values.length!==360||!values.every(n=>Number.isInteger(n)&&n>=0&&n<=50*255))
                throw Error('Incomplete minimap difference');
            return values;
        }
        try{
            const a=rays(before),b=rays(after),gain=density(b,a),loss=density(a,b);
            return gain.map((g,i)=>(g-loss[i])/(255*50));
        }finally{
            for(let i=items.length-1;i>=0;i--)items[i].dispose();
        }
    }

    function crop(image,cv){
        if(image.width!==1920||image.height!==1080)throw Error('Expected a native 1080p frame');
        return new cv.Mat(image,new cv.Rect(62,19,212,212));
    }

    function fit(change){
        if(!Array.isArray(change)||change.length!==360||
            !change.every(n=>Number.isFinite(n)&&Math.abs(n)<=1))return null;

        const energy=change.reduce((s,x)=>s+x*x,0);
        if(!energy)return null;
        // Prefix sums cover the pair of sectors even when they cross north.
        const sums=[0];
        for(let i=0;i<540;i++)sums.push(sums[i]+change[i%360]);

        let best=null, max=0;
        for(let w=2;w<=90;w++){
            const norm=1/Math.sqrt(2*w*energy);
            for(let i=0;i<360;i++){
                const first=sums[i+w]-sums[i],second=sums[i+90+w]-sums[i+90];
                const score=Math.abs(first-second)*norm;
                if(score<=max)continue;
                max=score;
                // An earlier (counterclockwise) turn brightens the first sector.
                const ccw=first>second;
                best={yaw:(i+45+(ccw?0:w))%360,turn:ccw?-w:w,score,
                      gain:(ccw?first:second)/w,loss:-(ccw?second:first)/w};
            }
        }
        return best;
    }

    // A single changing icon can also produce a bright sector. Check
    // both edges and the direction and size of the native mouse turn.
    function reliable(reading,dx){
        if(!reading||!Number.isInteger(dx)||!dx||Math.abs(dx)>750 ||
           !Number.isInteger(reading.yaw)||reading.yaw<0||reading.yaw>=360||
           !Number.isInteger(reading.turn)||!['score','gain','loss'].every(k=>
               Number.isFinite(reading[k])&&reading[k]<1.001))return false;
        const response=reading.turn/dx;
        return response>=.05&&response<=.16&&reading.score>=.8&&reading.gain>=.5&&reading.loss>=.5;
    }

    // Own at most two minimaps from the current request. Release crops
    // when the next image replaces them or when the request ends.
    function tracker(cv){
        const pair=[];
        function clear(){while(pair.length)pair.shift().image.dispose();}
        function observe(image,o){
            const map=crop(image,cv);
            try{
                if(pair.length===2)pair.shift().image.dispose();
                pair.push({image:map.clone(),frame:o.frameId,session:o.session});
            }finally{map.dispose();}
        }
        function areConsecutive(before,after){
            return pair.length===2&&pair[0].frame===before.frameId&&pair[1].frame===after.frameId&&
               pair[0].session===before.session&&pair[1].session===before.session&&after.session===before.session&&
               after.frameId===before.frameId+1;
        }

        function measure(before,after,dx){
            if(!areConsecutive(before,after))return null;
            const estimate=fit(spokeChanges(pair[0].image,pair[1].image,cv));
            return reliable(estimate,dx)?estimate:null;
        }

        // Compare the same crop on consecutive images already retained by observe().
        function playerArrow(before,after,towerPose){
            if(!areConsecutive(before,after))return null;
            const ref=playerMarker(towerPose,cv);
            try{
                const [was,now]=pair.map(p=>overlap(p.image,ref,cv));
                return {
                    previousOverlap:was,currentOverlap:now,
                    turnedLeft:was<.65&&now>=.90,
                    stillFacingLeft:was>=.90&&now>=.90
                };
            }finally{ref.dispose();}
        }

        return {observe,measure,playerArrow,clear};
    }

    // After A at the tower, Kaeya visibly turned left even though the
    // minimap terrain hadn't scrolled. Look at the blue player marker.
    function playerMarker(image,cv){
        return image.inRange(new cv.Scalar(220,160,0), new cv.Scalar(255,255,140,255));
    }

    // Fraction of the cyan silhouette shared with the recorded sidestep.
    function overlap(map,reference,cv){
        let center,mask,markerInput,referenceInput,output;
        try{
            center=new cv.Mat(map,new cv.Rect(90,90,32,32));
            mask=playerMarker(center,cv);
            const n=Number(cv.Cv2.countNonZero(mask)),size=Number(cv.Cv2.countNonZero(reference));
            if(n<220||n>260||size!==235)return NaN; // Missing or obscured marker.
            markerInput=cv.InputArray.create(mask);
            referenceInput=cv.InputArray.create(reference);
            output=cv.OutputArray.create(mask);
            cv.Cv2.bitwiseAnd(markerInput,referenceInput,output);
            const common=Number(cv.Cv2.countNonZero(mask));
            return common/(n+size-common);
        }finally{
            output?.dispose();
            referenceInput?.dispose();
            markerInput?.dispose();
            mask?.dispose();
            center?.dispose();
        }
    }

    const api={spokeChanges, fit, reliable, tracker};
    if(typeof module!=='undefined'&&module.exports)module.exports=api;
    root.TurnCompass=api;
    return api;
})(typeof globalThis!=='undefined'?globalThis:this);
