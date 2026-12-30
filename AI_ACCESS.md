# Capitalive для ChatGPT, Lumina и Claude

Версия от 30 декабря 2026 года. Ссылки ведут на [проверенный Preview](https://capitalive-2ht4sfkdi-yilin1207s-projects.vercel.app/chart?symbol=USOIL&tf=H4&layer=claude). Основной домен обновляется только после согласования.

## Короткая инструкция для ассистента

1. Запроси [компактный JSON](https://capitalive-2ht4sfkdi-yilin1207s-projects.vercel.app/api/analysis?symbol=USOIL&include_h1=1&compact=1) или [HTML без JavaScript](https://capitalive-2ht4sfkdi-yilin1207s-projects.vercel.app/ai?symbol=USOIL&include_h1=1). Замени USOIL нужным символом. Сверь symbol, epic, environment, provider и quote_type.
2. Проверь as_of, timestamp поставщика, возраст на момент чтения, market_status, freshness, coverage и issues. Указывай время UTC. Публикуй текущую цену только при LIVE и актуальном timestamp. Если копия устарела, заново вызови [market](https://capitalive-2ht4sfkdi-yilin1207s-projects.vercel.app/api/market?symbol=USOIL). При недоступности источника сообщи об этом. Не подставляй Close вместо текущей цены.
3. Для самостоятельного разбора скачай [историю H4](https://capitalive-2ht4sfkdi-yilin1207s-projects.vercel.app/api/candles?symbol=USOIL&tf=H4&limit=300). Держи одну сторону цены и одну сетку времени. Используй только закрытые свечи, известные на момент разбора. Не считай кандидата подтверждённым до закрытия подтверждающей свечи. Не соединяй последовательности через необъяснённый пропуск.
4. Сопоставь числа с [чистым PNG](https://capitalive-2ht4sfkdi-yilin1207s-projects.vercel.app/api/chart?symbol=USOIL&tf=H4&clean=1&format=png) или [SVG](https://capitalive-2ht4sfkdi-yilin1207s-projects.vercel.app/api/chart?symbol=USOIL&tf=MN&clean=1&format=svg). Уточни время данных на картинке. Последняя формирующаяся свеча может измениться между запросами.
5. [Структуру](https://capitalive-2ht4sfkdi-yilin1207s-projects.vercel.app/api/structure?symbol=USOIL&tf=H4) читай отдельно, если пользователь просит сверку с движком. Отделяй наблюдения, расчёты Capitalive и собственную интерпретацию. У ассистента без HTTP-доступа запроси у пользователя экспорт JSON. Ключи, cookie и MCP-токен для чтения не нужны.

## Контракт GET

[Каталог API](https://capitalive-2ht4sfkdi-yilin1207s-projects.vercel.app/api) · [llms.txt](https://capitalive-2ht4sfkdi-yilin1207s-projects.vercel.app/llms.txt) · [состояние сервиса](https://capitalive-2ht4sfkdi-yilin1207s-projects.vercel.app/api/health) · [инструменты](https://capitalive-2ht4sfkdi-yilin1207s-projects.vercel.app/api/instruments). Все пути ниже относительны к указанному Preview. Время свечи обозначает начало периода в UTC.

| Запрос | Содержимое |
|---|---|
| `/api/instruments?symbol=WTI` | Инструмент, псевдонимы, доступные периоды, pa_supported |
| `/api/market?symbol=XTIUSD` | Одна котировка, Bid/Ask, расчётный Mid, spread, сессия и задержка |
| [snapshot](https://capitalive-2ht4sfkdi-yilin1207s-projects.vercel.app/api/snapshot?symbol=USOIL) | Котировка, уровни и по три свечи MN1, W1, D1, H4 по умолчанию |
| [analysis](https://capitalive-2ht4sfkdi-yilin1207s-projects.vercel.app/api/analysis?symbol=USOIL&include_h1=1&limit=60) | По умолчанию 30 свечей. include_h1=1 добавляет H1. compact=1 сокращает выдачу до трёх свечей по умолчанию и убирает reconciliation |
| `/api/candles?symbol=EURUSD&tf=D1&limit=100` | Обе стороны OHLC. Значение null означает отсутствие стороны. Для H4 и D1 доступно grid=ny |
| `/api/chart?symbol=NAS100&tf=D1&format=png&clean=1&limit=120&side=bid` | Серверная картинка, 20–240 свечей. clean=1 или layers=none отключает автоматические элементы |
| `/api/structure?symbol=USOIL&tf=H4` | Вычисленная PA-структура. Без параметра периода сохранён прежний контракт |
| `/ai?symbol=EU50&include_h1=1` | Серверный HTML с таблицами OHLC, доступный обычному GET |

Для мультипериодного JSON действует UTC, side=bid или ask, limit от 1 до 240. Для MN1 доступно до 60. В series[TF].bars указаны time, open, high, low, close и is_closed. В levels содержатся open, open_at, previous.high/low и MN1.year_open при наличии соответствующей свечи. В полном режиме reconciliation показывает число совпадений, непроверяемых периодов и расхождения на пересечении историй. REQUESTED_FRAMES_PRESENT означает наличие всех серий. Проверяй отдельно short history, missing side, текущий период и потери при валидации.

Для истории доступны tf или timeframe, MN равнозначен MN1. Лимит от 1 до 1000, для MN1 до 60. Передавай next_to следующему запросу как to в UTC Unix seconds, пока есть более старые записи. Убирай дубли по времени открытия. Параметр to ограничивает время открытия включительно. Для исторического воспроизведения отдельно отсекай периоды, закрывшиеся позже среза. Пагинация NY H4/D1 не поддерживается.

## Слои и ограничения

- RAW содержит нормализованные наблюдения брокера и явно помеченные агрегаты. [Источники и сетки](DATA_SOURCES.md).
- STRUCTURE содержит результаты алгоритмов PA. Время формирования и время подтверждения могут различаться. Поля доказательств зависят от типа элемента.
- ENGINE доступен по запросу через PA Evidence, brief и desk-report. Для независимого анализа достаточно RAW. Сетка PA может отличаться от UTC.
- USER хранит ручную разметку в данном браузере. Рисунки Claude используют отдельный серверный слой. Ручные объекты не входят в открытый RAW и чистый экспорт.

Проверяй HTTP-код и Content-Type. При 400 исправь параметры, при 429 выдержи Retry-After, при 503 не делай вывод о состоянии рынка. Даже HTTP 200 может содержать PARTIAL. Запрашивай инструменты последовательно и повторяй только недостающие серии. Ограничения истории на экземпляре сервера составляют 60 запросов в минуту на клиента, 240 суммарно и отдельный бюджет в 48 запросов в минуту к поставщику. Это не глобальные квоты. Не используй интерфейс для массовой перепубликации данных.
