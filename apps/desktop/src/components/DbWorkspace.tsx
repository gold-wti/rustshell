import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Database,
  Download,
  Loader2,
  Play,
  RefreshCw,
  Table2,
} from "lucide-react";
import {
  ColumnSchema,
  dbConnect,
  dbDisconnect,
  dbExecuteSql,
  dbListDatabases,
  dbListTables,
  dbTableSchema,
  QueryResult,
  TableInfo,
} from "../api/tauri";
import { TerminalTab, useAppStore } from "../stores/appStore";

interface Props {
  tab: TerminalTab;
  active: boolean;
}

const PAGE_SIZE = 100;

function quoteIdent(dbType: string, name: string): string {
  if (dbType === "postgres") {
    return `"${name.replace(/"/g, '""')}"`;
  }
  return `\`${name.replace(/`/g, "``")}\``;
}

function formatCell(val: unknown): string {
  if (val === null || val === undefined) return "NULL";
  if (typeof val === "object") return JSON.stringify(val);
  return String(val);
}

export function DbWorkspace({ tab, active }: Props) {
  const cfg = tab.dbConfig!;
  const updateTab = useAppStore((s) => s.updateTab);
  const sessionIdRef = useRef<string | null>(null);

  const [connecting, setConnecting] = useState(true);
  const [connError, setConnError] = useState<string | null>(null);

  const [databases, setDatabases] = useState<string[]>([]);
  const [expandedDb, setExpandedDb] = useState<string | null>(null);
  const [tablesByDb, setTablesByDb] = useState<Record<string, TableInfo[]>>({});
  const [loadingDb, setLoadingDb] = useState<string | null>(null);

  const [activeDb, setActiveDb] = useState<string>(cfg.default_db ?? "");
  const [activeTable, setActiveTable] = useState<string | null>(null);
  const [page, setPage] = useState(0);

  const [sql, setSql] = useState("");
  const [resultTab, setResultTab] = useState<"data" | "schema">("data");
  const [queryResult, setQueryResult] = useState<QueryResult | null>(null);
  const [schema, setSchema] = useState<ColumnSchema[]>([]);
  const [running, setRunning] = useState(false);
  const [queryError, setQueryError] = useState<string | null>(null);

  const loadDatabases = useCallback(async (sid: string) => {
    const dbs = await dbListDatabases(sid);
    setDatabases(dbs);
    if (cfg.default_db && dbs.includes(cfg.default_db)) {
      setActiveDb(cfg.default_db);
    } else if (dbs.length > 0 && !cfg.default_db) {
      setActiveDb(dbs[0]);
    }
  }, [cfg.default_db]);

  useEffect(() => {
    let cancelled = false;
    setConnecting(true);
    setConnError(null);

    dbConnect(cfg.id)
      .then(async (sid) => {
        if (cancelled) {
          dbDisconnect(sid).catch(() => {});
          return;
        }
        sessionIdRef.current = sid;
        updateTab(tab.tabId, { sessionId: sid, status: "connected" });
        await loadDatabases(sid);
      })
      .catch((err) => {
        if (!cancelled) {
          const msg = String(err);
          setConnError(msg);
          updateTab(tab.tabId, { status: "error", error: msg });
        }
      })
      .finally(() => {
        if (!cancelled) setConnecting(false);
      });

    return () => {
      cancelled = true;
      const sid = sessionIdRef.current;
      sessionIdRef.current = null;
      if (sid) {
        dbDisconnect(sid).catch(() => {});
      }
    };
  }, [cfg.id, tab.tabId, tab.reconnectNonce, updateTab, loadDatabases]);

  useEffect(() => {
    if (tab.status === "closed" && sessionIdRef.current) {
      const sid = sessionIdRef.current;
      sessionIdRef.current = null;
      dbDisconnect(sid).catch(() => {});
    }
  }, [tab.status]);

  const toggleDatabase = async (dbName: string) => {
    setActiveDb(dbName);
    if (expandedDb === dbName) {
      setExpandedDb(null);
      return;
    }
    setExpandedDb(dbName);
    const sid = sessionIdRef.current;
    if (!sid) return;
    if (!tablesByDb[dbName]) {
      setLoadingDb(dbName);
      try {
        const list = await dbListTables(sid, dbName);
        setTablesByDb((prev) => ({ ...prev, [dbName]: list }));
      } catch (err) {
        setQueryError(String(err));
      } finally {
        setLoadingDb(null);
      }
    }
  };

  const refreshDatabaseTables = async (dbName: string) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    setLoadingDb(dbName);
    try {
      const list = await dbListTables(sid, dbName);
      setTablesByDb((prev) => ({ ...prev, [dbName]: list }));
    } catch (err) {
      setQueryError(String(err));
    } finally {
      setLoadingDb(null);
    }
  };

  const runSql = async (targetSql: string, dbOverride?: string) => {
    const sid = sessionIdRef.current;
    if (!sid || !targetSql.trim()) return;
    setRunning(true);
    setQueryError(null);
    try {
      const res = await dbExecuteSql(
        sid,
        (dbOverride ?? activeDb) || null,
        targetSql
      );
      setQueryResult(res);
      setResultTab("data");
    } catch (err) {
      setQueryError(String(err));
    } finally {
      setRunning(false);
    }
  };

  const openTable = async (dbName: string, tableName: string, pageIdx = 0) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    setActiveDb(dbName);
    setActiveTable(tableName);
    setPage(pageIdx);

    const qTable = quoteIdent(cfg.db_type, tableName);
    const selectSql = `SELECT * FROM ${qTable} LIMIT ${PAGE_SIZE} OFFSET ${
      pageIdx * PAGE_SIZE
    };`;
    setSql(selectSql);
    await runSql(selectSql, dbName);

    // 并行拉取表结构
    dbTableSchema(sid, dbName, tableName)
      .then(setSchema)
      .catch(() => setSchema([]));
  };

  const exportFile = (format: "json" | "csv") => {
    if (!queryResult || queryResult.columns.length === 0) return;
    let content = "";
    let mime = "application/json";
    if (format === "json") {
      const objs = queryResult.rows.map((r) => {
        const obj: Record<string, unknown> = {};
        queryResult.columns.forEach((col, i) => {
          obj[col] = r[i];
        });
        return obj;
      });
      content = JSON.stringify(objs, null, 2);
    } else {
      mime = "text/csv;charset=utf-8";
      const esc = (v: unknown) => {
        const s = v === null || v === undefined ? "" : formatCell(v);
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const lines = [
        queryResult.columns.map(esc).join(","),
        ...queryResult.rows.map((r) => r.map(esc).join(",")),
      ];
      content = lines.join("\n");
    }

    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${activeTable || "query_result"}.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!active) return null;

  if (connecting) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-zinc-400">
        <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
        <span>
          正在连接 {cfg.name} ({cfg.host}:{cfg.port})
          {cfg.ssh_host_id ? " · 通过 SSH 隧道" : ""}...
        </span>
      </div>
    );
  }

  if (tab.status === "closed") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-zinc-400">
        <div>已断开数据库连接</div>
        <div className="text-zinc-500">右键顶部标签点击「连接」即可重新建立连接</div>
      </div>
    );
  }

  if (connError) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-8 text-center text-xs">
        <div className="text-sm font-medium text-red-400">数据库连接失败</div>
        <div className="max-w-xl break-all rounded-md border border-red-500/30 bg-red-500/10 p-3 font-mono text-red-300">
          {connError}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full w-full overflow-hidden bg-zinc-950 text-xs">
      {/* 左侧：数据库 / 表 树 */}
      <div className="flex w-56 shrink-0 flex-col border-r border-zinc-800 bg-zinc-900/40">
        <div className="flex h-9 items-center justify-between border-b border-zinc-800 px-2.5 text-zinc-400">
          <span className="truncate font-medium">
            {cfg.db_type === "postgres" ? "PostgreSQL" : "MySQL"} ·{" "}
            {databases.length} 库
          </span>
          <button
            onClick={() =>
              sessionIdRef.current && loadDatabases(sessionIdRef.current)
            }
            title="刷新库列表"
            className="rounded p-1 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
          {databases.map((dbName) => {
            const isExpanded = expandedDb === dbName;
            const tables = tablesByDb[dbName] || [];
            return (
              <div key={dbName}>
                <div
                  onClick={() => toggleDatabase(dbName)}
                  className={`group flex cursor-pointer items-center justify-between rounded px-1.5 py-1.5 hover:bg-zinc-800/70 ${
                    activeDb === dbName ? "text-sky-300" : "text-zinc-300"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    {isExpanded ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                    )}
                    <Database className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                    <span className="truncate font-mono">{dbName}</span>
                  </div>
                  {isExpanded && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        refreshDatabaseTables(dbName);
                      }}
                      className="hidden rounded p-0.5 text-zinc-500 hover:text-zinc-200 group-hover:block"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${
                          loadingDb === dbName ? "animate-spin" : ""
                        }`}
                      />
                    </button>
                  )}
                </div>

                {isExpanded && (
                  <div className="mt-0.5 space-y-0.5 pl-4">
                    {loadingDb === dbName && tables.length === 0 ? (
                      <div className="px-2 py-1 text-[11px] text-zinc-500">
                        加载表...
                      </div>
                    ) : tables.length === 0 ? (
                      <div className="px-2 py-1 text-[11px] text-zinc-600">
                        无数据表
                      </div>
                    ) : (
                      tables.map((t) => (
                        <div
                          key={t.name}
                          onClick={() => openTable(dbName, t.name, 0)}
                          title={t.comment || t.name}
                          className={`flex cursor-pointer items-center justify-between rounded px-2 py-1 hover:bg-zinc-800/80 ${
                            activeDb === dbName && activeTable === t.name
                              ? "bg-sky-500/15 text-sky-300"
                              : "text-zinc-300"
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <Table2 className="h-3 w-3 shrink-0 text-zinc-500" />
                            <span className="truncate font-mono text-[11px]">
                              {t.name}
                            </span>
                          </span>
                          {t.rows_estimate != null && (
                            <span className="ml-1 shrink-0 font-mono text-[10px] text-zinc-600">
                              {t.rows_estimate}
                            </span>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* 右侧：SQL 编辑器 + 结果/表结构区 */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* SQL 编辑器 */}
        <div className="flex h-40 shrink-0 flex-col border-b border-zinc-800">
          <div className="flex h-9 items-center justify-between border-b border-zinc-800/80 bg-zinc-900/50 px-3">
            <div className="flex items-center gap-2 text-zinc-400">
              <span>当前库：</span>
              <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-sky-300">
                {activeDb || "(未选择)"}
              </span>
            </div>
            <button
              disabled={running || !sql.trim()}
              onClick={() => runSql(sql)}
              className="flex items-center gap-1 rounded bg-sky-600 px-3 py-1 font-medium text-white hover:bg-sky-500 disabled:opacity-40"
            >
              {running ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              <span>运行 (⌘↵)</span>
            </button>
          </div>
          <textarea
            value={sql}
            onChange={(e) => setSql(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                runSql(sql);
              }
            }}
            spellCheck={false}
            placeholder="输入 SQL 查询语句，按 ⌘+Enter / Ctrl+Enter 执行，或在左侧点击数据表自动浏览..."
            className="flex-1 resize-none bg-zinc-950 p-3 font-mono text-xs leading-relaxed text-zinc-100 outline-none select-text"
          />
        </div>

        {/* 结果区顶栏 */}
        <div className="flex h-9 shrink-0 items-center justify-between border-b border-zinc-800 bg-zinc-900/50 px-3">
          <div className="flex items-center gap-1">
            <button
              onClick={() => setResultTab("data")}
              className={`flex items-center gap-1 rounded px-2.5 py-1 ${
                resultTab === "data"
                  ? "bg-zinc-800 text-zinc-100"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Table2 className="h-3.5 w-3.5" />
              <span>查询结果</span>
            </button>
            <button
              disabled={!activeTable}
              onClick={() => setResultTab("schema")}
              className={`flex items-center gap-1 rounded px-2.5 py-1 disabled:opacity-40 ${
                resultTab === "schema"
                  ? "bg-zinc-800 text-zinc-100"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Columns3 className="h-3.5 w-3.5" />
              <span>表结构 {activeTable ? `(${activeTable})` : ""}</span>
            </button>
          </div>

          <div className="flex items-center gap-3 text-zinc-400">
            {queryResult && (
              <span className="font-mono text-[11px]">
                耗时 {queryResult.elapsed_ms}ms ·{" "}
                {queryResult.columns.length > 0
                  ? `${queryResult.rows.length} 行`
                  : `影响 ${queryResult.affected_rows} 行`}
              </span>
            )}
            {resultTab === "data" &&
              queryResult &&
              queryResult.columns.length > 0 && (
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => exportFile("csv")}
                    className="flex items-center gap-1 rounded bg-zinc-800 px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-700"
                  >
                    <Download className="h-3 w-3" />
                    <span>CSV</span>
                  </button>
                  <button
                    onClick={() => exportFile("json")}
                    className="flex items-center gap-1 rounded bg-zinc-800 px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-700"
                  >
                    <Download className="h-3 w-3" />
                    <span>JSON</span>
                  </button>
                </div>
              )}
          </div>
        </div>

        {queryError && (
          <div className="bg-red-500/10 px-3 py-2 font-mono text-xs text-red-400">
            {queryError}
          </div>
        )}

        {/* 结果表格 / 表结构表格 */}
        <div className="flex-1 overflow-auto">
          {resultTab === "schema" ? (
            <table className="w-full text-left font-mono text-[11px]">
              <thead className="sticky top-0 bg-zinc-900 text-zinc-400">
                <tr className="border-b border-zinc-800">
                  <th className="px-3 py-1.5">字段名</th>
                  <th className="px-3 py-1.5">类型</th>
                  <th className="px-3 py-1.5">可空</th>
                  <th className="px-3 py-1.5">键</th>
                  <th className="px-3 py-1.5">默认值</th>
                  <th className="px-3 py-1.5">注释</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60">
                {schema.map((col) => (
                  <tr key={col.name} className="hover:bg-zinc-900/60">
                    <td className="px-3 py-1.5 text-zinc-100">{col.name}</td>
                    <td className="px-3 py-1.5 text-sky-300">
                      {col.data_type}
                    </td>
                    <td className="px-3 py-1.5 text-zinc-400">
                      {col.nullable ? "YES" : "NO"}
                    </td>
                    <td className="px-3 py-1.5 text-amber-400">{col.key}</td>
                    <td className="px-3 py-1.5 text-zinc-400">
                      {col.default_value ?? "NULL"}
                    </td>
                    <td className="px-3 py-1.5 font-sans text-zinc-400">
                      {col.comment ?? ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : !queryResult ? (
            <div className="flex h-full items-center justify-center text-zinc-500">
              在左侧选择数据表，或在上方输入 SQL 运行查询
            </div>
          ) : queryResult.columns.length === 0 ? (
            <div className="flex h-full items-center justify-center text-emerald-400">
              执行成功，影响 {queryResult.affected_rows} 行（耗时{" "}
              {queryResult.elapsed_ms}ms）
            </div>
          ) : (
            <table className="w-full border-collapse text-left font-mono text-[11px]">
              <thead className="sticky top-0 bg-zinc-900 text-zinc-400">
                <tr className="border-b border-zinc-800">
                  <th className="w-10 border-r border-zinc-800/70 px-2 py-1.5 text-center text-zinc-600">
                    #
                  </th>
                  {queryResult.columns.map((col) => (
                    <th
                      key={col}
                      className="max-w-xs truncate border-r border-zinc-800/70 px-2.5 py-1.5 font-medium"
                    >
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/50">
                {queryResult.rows.map((row, rIdx) => (
                  <tr key={rIdx} className="hover:bg-zinc-900/70">
                    <td className="border-r border-zinc-800/50 px-2 py-1 text-center text-zinc-600">
                      {page * PAGE_SIZE + rIdx + 1}
                    </td>
                    {row.map((cell, cIdx) => {
                      const isNull = cell === null || cell === undefined;
                      const text = formatCell(cell);
                      return (
                        <td
                          key={cIdx}
                          title={text}
                          className={`max-w-xs truncate border-r border-zinc-800/50 px-2.5 py-1 select-text ${
                            isNull ? "italic text-zinc-600" : "text-zinc-200"
                          }`}
                        >
                          {text}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {/* 分页条（点击左侧表浏览时显示） */}
        {activeTable && resultTab === "data" && (
          <div className="flex h-8 shrink-0 items-center justify-between border-t border-zinc-800 bg-zinc-900/50 px-3 text-[11px] text-zinc-400">
            <span>
              表 <span className="font-mono text-zinc-200">{activeTable}</span>{" "}
              · 每页 {PAGE_SIZE} 条
            </span>
            <div className="flex items-center gap-2">
              <button
                disabled={page === 0 || running}
                onClick={() => openTable(activeDb, activeTable, page - 1)}
                className="flex items-center gap-0.5 rounded px-2 py-0.5 hover:bg-zinc-800 disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>上一页</span>
              </button>
              <span className="font-mono">第 {page + 1} 页</span>
              <button
                disabled={
                  running ||
                  !queryResult ||
                  queryResult.rows.length < PAGE_SIZE
                }
                onClick={() => openTable(activeDb, activeTable, page + 1)}
                className="flex items-center gap-0.5 rounded px-2 py-0.5 hover:bg-zinc-800 disabled:opacity-40"
              >
                <span>下一页</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
