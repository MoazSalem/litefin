#include "subtitle_snapshot.h"
#include <assert.h>
#include <string.h>
#include <stdio.h>
int main(void){
    char out[27000];subtitle_clear();subtitle_json(out,sizeof out);assert(!strcmp(out,"[]"));
    const unsigned char text[]="<b>\n\xD0\xAF";
    subtitle_add(4,1000,2000,text,sizeof text-1);subtitle_json(out,sizeof out);
    assert(strstr(out,"\"index\":4"));assert(strstr(out,"\"startMs\":1000"));assert(strstr(out,"3c623e0ad0af"));
    subtitle_add(5,1000,900,text,sizeof text-1);subtitle_json(out,sizeof out);assert(!strstr(out,"\"index\":5"));
    for(int i=0;i<18;i++)subtitle_add(i,1000,2000,text,sizeof text-1);
    subtitle_json(out,sizeof out);assert(!strstr(out,"\"index\":4"));assert(strstr(out,"\"index\":17"));
    subtitle_clear();subtitle_add(4,1000,6000,text,sizeof text-1);
    for(int i=0;i<20;i++)subtitle_add(10+i,7000+i*100,9000+i*100,text,sizeof text-1);
    subtitle_json_at(out,sizeof out,2000);assert(strstr(out,"\"index\":4"));
    subtitle_clear();subtitle_json(out,sizeof out);assert(!strcmp(out,"[]"));
    puts("OK: bounded UTF-8 subtitle snapshot, invalid cue rejection, seek reset");
}
