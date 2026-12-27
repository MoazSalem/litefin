cmake_minimum_required(VERSION 3.13)
project(litefin_integrated_probe C)
find_package(PkgConfig REQUIRED)
pkg_check_modules(LS2 REQUIRED IMPORTED_TARGET luna-service2)
pkg_check_modules(GLIB REQUIRED IMPORTED_TARGET glib-2.0)
set(FFMPEG_PREFIX "" CACHE PATH "Existing Native App Kit FFmpeg install prefix")
if(NOT EXISTS "${FFMPEG_PREFIX}/include/libavformat/avformat.h")
    message(FATAL_ERROR "Native App Kit FFmpeg headers not found: ${FFMPEG_PREFIX}")
endif()
add_executable(starfish-probe src/probe.c src/load_probe.c src/feed_probe.c src/packet_buffer.c src/container_source.c src/usb_browser.c src/subtitle_snapshot.c)
find_package(Threads REQUIRED)
target_link_libraries(starfish-probe PRIVATE Threads::Threads)
set_target_properties(starfish-probe PROPERTIES C_STANDARD 11 C_STANDARD_REQUIRED YES BUILD_WITH_INSTALL_RPATH TRUE INSTALL_RPATH "$ORIGIN/lib")
target_compile_options(starfish-probe PRIVATE -Wall -Wextra)
target_include_directories(starfish-probe SYSTEM PRIVATE "${FFMPEG_PREFIX}/include")
foreach(lib avformat avcodec swresample avutil)
    if(NOT EXISTS "${FFMPEG_PREFIX}/lib/lib${lib}-wnk.so")
        message(FATAL_ERROR "Missing lib${lib}-wnk.so in ${FFMPEG_PREFIX}/lib")
    endif()
    target_link_libraries(starfish-probe PRIVATE "${FFMPEG_PREFIX}/lib/lib${lib}-wnk.so")
endforeach()
# DT_RPATH also applies to the bundled libraries' indirect dependencies.
set_property(TARGET starfish-probe APPEND_STRING PROPERTY LINK_FLAGS " -Wl,--disable-new-dtags -Wl,-rpath-link,${FFMPEG_PREFIX}/lib")
target_link_libraries(starfish-probe PRIVATE PkgConfig::LS2 PkgConfig::GLIB ${CMAKE_DL_LIBS} atomic)
enable_language(CXX)
set(WNK_WEBOS ON)
include(cmake/LibDovi.cmake)
target_sources(starfish-probe PRIVATE src/dovi.cpp src/dovi_bridge.cpp)
target_include_directories(starfish-probe PRIVATE src)
target_compile_features(starfish-probe PRIVATE cxx_std_17)
target_compile_definitions(starfish-probe PRIVATE WNK_HAVE_DOVI=1)
target_link_libraries(starfish-probe PRIVATE wnk_dovi)

target_link_options(starfish-probe PRIVATE -static-libstdc++)

# Actual standalone HTTP read-ahead/curl implementation; no new linked system
# curl dependency. Compile from the included, unchanged Phase3D reference.
set(PHASE3D "${CMAKE_CURRENT_SOURCE_DIR}/../phase3d-reference")
target_sources(starfish-probe PRIVATE src/http_reader_bridge.cpp
    "${PHASE3D}/net/src/http.cpp" "${PHASE3D}/net/src/http_stream.cpp"
    "${PHASE3D}/net/src/curl_transport.cpp" "${PHASE3D}/net/src/curl_api.cpp"
    "${PHASE3D}/async/src/async.cpp" "${PHASE3D}/logging/src/log.cpp")
target_include_directories(starfish-probe PRIVATE "${PHASE3D}/net/include"
    "${PHASE3D}/async/include" "${PHASE3D}/logging/include")
target_include_directories(starfish-probe SYSTEM PRIVATE "${PHASE3D}/third_party/curl/include")
