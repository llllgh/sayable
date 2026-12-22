import {Capacitor,registerPlugin} from '@capacitor/core';

const service=registerPlugin('NarrationPrepare');
export const hasBackgroundNarration=()=>Capacitor.getPlatform?.()==='android'&&Capacitor.isPluginAvailable?.('NarrationPrepare');
export const backgroundActive=s=>['running','pausing'].includes(s?.phase);
export const backgroundStatus=()=>hasBackgroundNarration()?service.status():Promise.resolve({});
export const startBackground=options=>service.start(options);
export const pauseBackground=id=>service.pause({id});
export const pendingNarration=async id=>hasBackgroundNarration()&&(await service.pending({id})).pending;
export const resetPendingNarration=id=>service.resetPending({id});
