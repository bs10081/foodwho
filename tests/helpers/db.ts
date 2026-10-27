/**
 * 測試用 D1 單列取得 helper（L2：測試 TypeScript gate）。
 *
 * D1 的 first() 回傳 `T | null`；測試裡多數查詢前提是「這列必須存在」，
 * 直接取屬性會在 nullable 上報 TS18047。firstRow 把這個前提變成明確的
 * 執行期斷言：查無列時丟出帶說明的錯誤（比 TypeError 更易判讀），
 * 同時讓 TypeScript 縮減為非 null。不弱化任何既有斷言。
 *
 * 這是測試替身工具，不是 worker 產品程式碼。
 */
export async function firstRow<T>(
  query: D1PreparedStatement,
  what: string,
): Promise<NonNullable<T>> {
  const row = await query.first<T>()
  if (row === null || row === undefined) {
    throw new Error(`測試前提失效：預期 ${what} 會查到一列，實際為 null`)
  }
  return row as NonNullable<T>
}
