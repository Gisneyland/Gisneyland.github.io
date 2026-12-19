// Single place that knows the admin_profiles and questionnaire_responses table shapes.
// Every method returns Supabase's { data, error } so callers keep their existing error handling.
(function (global) {
  const client = () => global.questionnaireSupabase;

  const PROFILE_COLUMNS = {
    session: 'user_id, nickname, full_name, phone, approval_status, account_role, permissions, privacy_consent_at, privacy_notice_version',
    roster: 'user_id, email, nickname, full_name, phone, approval_status, account_role, permissions, privacy_consent_at, screener_number',
    editorAccess: 'account_role,approval_status,privacy_consent_at',
    screenerAccess: 'screener_number, approval_status, privacy_consent_at',
    screenerNumber: 'screener_number'
  };

  // 列表只投影畫面／分析／地圖／待辦／CDC 匯出實際用到的 response_data
  // 欄位（issue #109）；完整答案在詳情（get）與 CSV 匯出（getMany）才撈，
  // 避免每筆把照片路徑等完整 JSON 都送到瀏覽器。
  const RESPONSE_LIST_DATA_KEYS = [
    'screener', 'screening_place', 'screening_place_coordinates',
    'nationality', 'screening_interpretation', 'screening_at',
    'hiv_window_period'
  ];
  const RESPONSE_COLUMNS = {
    list: 'id, created_at, language, schema_version, anonymous_consult_code, consult_uploads, task_progress, status, updated_at, '
      + 'screener:response_data->>screener, screening_place:response_data->>screening_place, '
      + 'screening_place_coordinates:response_data->screening_place_coordinates, '
      + 'nationality:response_data->nationality, '
      + 'screening_interpretation:response_data->screening_interpretation, '
      + 'screening_at:response_data->>screening_at, '
      + 'hiv_window_period:response_data->>hiv_window_period',
    detail: 'id, created_at, language, schema_version, response_data, anonymous_consult_code, consult_uploads, task_progress, status, updated_at'
  };

  // 把投影別名收回 response_data，讓既有列表／分析程式維持同一形狀；
  // _detailLoaded 標記完整資料是否已撈，詳情編輯前必須為 true，
  // 否則以投影子集覆寫 response_data 會洗掉其他答案。
  function normalizeListRow(row) {
    if (!row || typeof row !== 'object') return row;
    if (row.response_data && typeof row.response_data === 'object') {
      row._detailLoaded = true;
      return row;
    }
    const data = {};
    RESPONSE_LIST_DATA_KEYS.forEach(key => {
      if (row[key] !== null && row[key] !== undefined) data[key] = row[key];
      delete row[key];
    });
    row.response_data = data;
    row._detailLoaded = false;
    return row;
  }

  async function listResult(query) {
    const { data, error, count } = await query;
    return { data: (Array.isArray(data) ? data : []).map(normalizeListRow), error, count };
  }

  const profiles = {
    columns: PROFILE_COLUMNS,
    fetchOwn(userId, columns) {
      return client().from('admin_profiles').select(columns).eq('user_id', userId).maybeSingle();
    },
    // 人員名冊分頁（issue #109）：range＋exact count，呼叫端以
    // 「載入更多」append，不再無上限全撈全渲染。nickname 可能重複，
    // 以 user_id 作次序鍵讓分頁穩定不重不漏。
    listRosterPage(offset, limit) {
      return client().from('admin_profiles')
        .select(PROFILE_COLUMNS.roster, { count: 'exact' })
        .order('nickname', { ascending: true })
        .order('user_id', { ascending: true })
        .range(offset, offset + limit - 1);
    },
    update(userId, patch, returning) {
      return client().from('admin_profiles').update(patch).eq('user_id', userId).select(returning).maybeSingle();
    }
  };

  const responses = {
    columns: RESPONSE_COLUMNS,
    insert(payload) {
      return client().from('questionnaire_responses').insert(payload);
    },
    // 每批一次請求；呼叫端負責分批（見 ResponseBatchModel.chunk）
    insertMany(rows) {
      return client().from('questionnaire_responses').insert(rows, { defaultToNull: false }).select('id');
    },
    // RLS 會讓無權限的刪除回傳 0 筆而非錯誤，所以回傳實際刪除的 id 供呼叫端核對
    deleteMany(ids) {
      return client().from('questionnaire_responses').delete().in('id', ids).select('id, response_data');
    },
    removePhotos(bucket, paths) {
      return client().storage.from(bucket).remove(paths);
    },
    // Oldest first, uncoded only. 呼叫端逐頁載入（不再無上限全撈）。
    listPendingPage(offset, size) {
      return listResult(client().from('questionnaire_responses')
        .select(RESPONSE_COLUMNS.list)
        .is('anonymous_consult_code', null)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(offset, offset + size - 1));
    },
    listRecent(filter, limit = 200) {
      let query = client().from('questionnaire_responses')
        .select(RESPONSE_COLUMNS.list)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(limit);
      if (filter === 'completed') query = query.not('anonymous_consult_code', 'is', null);
      return listResult(query);
    },
    // head count：只問總數不撈列，供「只顯示最近 200 筆／待處理共 N 筆」提示。
    countPending() {
      return client().from('questionnaire_responses')
        .select('id', { count: 'exact', head: true })
        .is('anonymous_consult_code', null);
    },
    countRecent(filter) {
      let query = client().from('questionnaire_responses')
        .select('id', { count: 'exact', head: true });
      if (filter === 'completed') query = query.not('anonymous_consult_code', 'is', null);
      return query;
    },
    get(id) {
      return client().from('questionnaire_responses').select(RESPONSE_COLUMNS.detail).eq('id', id).maybeSingle();
    },
    // CSV 匯出用：依 id 分批撈完整答案（呼叫端分批，避免 URL 過長）。
    getMany(ids) {
      return client().from('questionnaire_responses')
        .select(RESPONSE_COLUMNS.detail).in('id', ids);
    },
    update(id, patch, returning) {
      return client().from('questionnaire_responses').update(patch).eq('id', id).select(returning).maybeSingle();
    },
    updateIfCurrent(id, updatedAt, patch, returning) {
      let query = client().from('questionnaire_responses').update(patch).eq('id', id);
      query = updatedAt == null ? query.is('updated_at', null) : query.eq('updated_at', updatedAt);
      return query.select(returning).maybeSingle();
    }
  };

  global.SiteData = { profiles, responses };
})(window);
