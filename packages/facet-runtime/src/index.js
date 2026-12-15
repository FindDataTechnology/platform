// @finddatatechnology/facet-runtime — facet 与 paas 共用的运行时面。
//
// 一个 specifier，一条边界：消费方只需 import 本包，符号的物理位置（现为
// paas 根 lib/ 与 server/）是实现细节。剖析：runtime.js 收拢 re-export，
// 本文件只是入口再导出。
export * from "./runtime.js";
