cmake_minimum_required(VERSION 3.4.1)

add_library(
        native-utils
        SHARED
        image.cpp
)

find_library(jnigraphics-lib jnigraphics)

target_link_libraries(
        native-utils
        ${jnigraphics-lib}
)

set(DICTATION "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../dictation")
set(ENGINE "${CMAKE_CURRENT_BINARY_DIR}/libdictation.a")
add_custom_command(
        OUTPUT "${ENGINE}"
        COMMAND "${CMAKE_COMMAND}" "-DABI=${ANDROID_ABI}" "-DENGINE=${ENGINE}"
                -P "${DICTATION}/build-android.cmake"
        DEPENDS "${DICTATION}/build-android.cmake" "${DICTATION}/build.sh" "${DICTATION}/src/lib.rs"
                "${DICTATION}/Cargo.toml" "${DICTATION}/Cargo.lock"
                "${DICTATION}/../../src/api/dictation/catalog.json"
        VERBATIM
)
add_library(tinyasr SHARED dictation.cpp "${ENGINE}")
target_include_directories(tinyasr PRIVATE "${DICTATION}/include")
target_link_libraries(tinyasr "${ENGINE}" z log android dl m)
