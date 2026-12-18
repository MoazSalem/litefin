// Host-only unit test of the actual standalone Annex-B filter, with a synthetic rewrite callback.
// Does NOT test real libdovi RPU conversion.
#include "wnk/media/dovi.hpp"
#include <cassert>
int main(){
  using namespace wnk::media;
  std::vector<uint8_t> data={0,0,0,1,0x26,1,0xaa,0,0,1,0x7c,1,0xbb,0,0,1,0x7e,1,0xcc};
  DoviStats stats;bool changed=hevc_dovi_p7_to_p81(&data,[](const uint8_t*,size_t,std::vector<uint8_t>*o,std::string*){*o={0x7c,1,0xdd};return true;},&stats);
  assert(changed&&stats.rpu_converted==1&&stats.el_dropped==1&&stats.rpu_dropped==0);
  assert((data==std::vector<uint8_t>{0,0,0,1,0x26,1,0xaa,0,0,0,1,0x7c,1,0xdd}));
  assert(dovi_converts_to_p81(7,true,6)&&!dovi_converts_to_p81(8,true,6));
}
