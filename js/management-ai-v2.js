"use strict";

(function () {
    const refreshButton = document.getElementById("yamManagementAIRefresh");
    const statusBox = document.getElementById("yamManagementAIStatus");
    const resultBox = document.getElementById("yamManagementAIResult");

    if (!refreshButton || !statusBox || !resultBox) return;

    function getEthiopianReportTimestamp() {
        const parts = new Intl.DateTimeFormat("en-US", {
            timeZone: "Africa/Addis_Ababa",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "numeric",
            minute: "2-digit",
            second: "2-digit",
            hour12: true
        }).formatToParts(new Date());

        const values = Object.fromEntries(
            parts.filter(part => part.type !== "literal")
                .map(part => [part.type, part.value])
        );

        const ethiopianDateObject = new Date(Date.UTC(
            Number(values.year),
            Number(values.month) - 1,
            Number(values.day),
            12
        ));

        const ethiopian = gregorianToEthiopian(ethiopianDateObject);

        return {
            date: formatEthiopianDate(
                ethiopian.year,
                ethiopian.month,
                ethiopian.day
            ),
            time: `${values.hour}:${values.minute}:${values.second} ${values.dayPeriod.toUpperCase()}`
        };
    }

    function renderAnalysis(markdown, reportTimestamp) {
        const escapeHtml = (value) => value
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");

        const ethiopianDate = reportTimestamp.date;

        const normalized = String(markdown || "")
            .replace(/\\([*_#`|])/g, "$1")
            .replace(/\r/g, "")
            .replace(/&amp;/g, "&")
            .replace(/((?:የሪፖርት\s*ቀን|የተፈጠረበት)\s*:\s*\**\s*)\d{4}-\d{2}-\d{2}/,
                (_, prefix) => prefix + ethiopianDate);
        const lines = normalized.split("\n");
        const output = [];
        let inList = false;

        const closeList = () => {
            if (inList) {
                output.push("</ul>");
                inList = false;
            }
        };

        const inline = (line) => escapeHtml(line)
            .replace(/`([^`]+)`/g, "<code>$1</code>")
            .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
            .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");

        const splitTableRow = (row) => row.trim()
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split("|")
            .map((cell) => cell.trim());

        const isTableSeparator = (row) =>
            /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(row.trim());

        for (let i = 0; i < lines.length; i++) {
            const rawLine = lines[i];
            const line = rawLine.trim();

            if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
                closeList();
                const headers = splitTableRow(line);
                const rows = [];
                i += 2;

                while (i < lines.length && lines[i].trim().includes("|") && lines[i].trim()) {
                    rows.push(splitTableRow(lines[i]));
                    i++;
                }
                i--;

                output.push("<table><thead><tr>" +
                    headers.map((cell) => `<th>${inline(cell)}</th>`).join("") +
                    "</tr></thead><tbody>" +
                    rows.map((row) => "<tr>" + headers.map((_, index) =>
                        `<td data-label="${escapeHtml(headers[index] || "")}">${inline(row[index] || "")}</td>`).join("") + "</tr>").join("") +
                    "</tbody></table>");
                continue;
            }

            if (!line) {
                closeList();
                continue;
            }
            if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(rawLine)) {
                closeList();
                output.push("<hr>");
                continue;
            }
            const heading = line.match(/^(#{1,4})\s+(.+)$/);
            if (heading) {
                closeList();
                const level = heading[1].length;
                output.push(`<h${level}>${inline(heading[2])}</h${level}>`);
                continue;
            }
            const item = line.match(/^[-*+]\s+(.+)$/);
            if (item) {
                if (!inList) {
                    output.push("<ul>");
                    inList = true;
                }
                output.push(`<li>${inline(item[1])}</li>`);
                continue;
            }
            closeList();
            output.push(`<p>${inline(line)}</p>`);
        }

        closeList();
        resultBox.innerHTML =
            `<p class="management-ai-report-timestamp">ቀን፦ ${escapeHtml(reportTimestamp.date)} | ሰዓት፦ ${escapeHtml(reportTimestamp.time)}</p>` +
            output.join("\n");
    }

    async function runAnalysis() {
        const reportTimestamp = getEthiopianReportTimestamp();
        refreshButton.disabled = true;
        statusBox.textContent = "🔎 የቢዝነስ መረጃ እየተሰበሰበ ነው...";
        resultBox.textContent = "";

        try {
            statusBox.textContent = "🤖 AI የንግድ መረጃውን እየተነተነ ነው...";

            const analysisResponse = await fetch("/api/management-ai-v2/analyze", {
                method: "POST",
                signal: AbortSignal.timeout(330000),
                headers: {
                    "Content-Type": "application/json",
                    "Accept": "application/json"
                },
                body: JSON.stringify({})
            });

            if (!analysisResponse.ok) {
                const errorData = await analysisResponse.json().catch(() => ({}));
                throw new Error(errorData.error || "AI analysis አልተሳካም።");
            }

            const reader = analysisResponse.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";
            let analysis = "";
            let finishReason = null;
            let doneReceived = false;

            while (true) {
                const { value, done } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });

                const events = buffer.split(/\r?\n\r?\n/);
                buffer = events.pop() || "";

                for (const event of events) {
                    const lines = event.split("\n");

                    for (const line of lines) {
                        if (!line.startsWith("data:")) continue;

                        const data = line.slice(5).trim();
                        if (!data) continue;
                        if (data === "[DONE]") {
                            doneReceived = true;
                            continue;
                        }

                        try {
                            const parsed = JSON.parse(data);
                        if (parsed?.error) throw new Error(parsed.error);
                            const choice = parsed?.choices?.[0];
                            if (choice?.finish_reason) finishReason = choice.finish_reason;
                            const content = choice?.delta?.content;

                            if (content) {
                                analysis += content;
                                
                            }
                        } catch (error) {
                            if (!(error instanceof SyntaxError)) throw error;
                            // Ignore non-JSON SSE control lines.
                        }
                    }
                }
            }

            buffer += decoder.decode();
            if (buffer.trim()) {
                for (const line of buffer.split("\n")) {
                    if (!line.startsWith("data:")) continue;
                    const data = line.slice(5).trim();
                    if (!data) continue;
                        if (data === "[DONE]") {
                            doneReceived = true;
                            continue;
                        }
                    try {
                        const parsed = JSON.parse(data);
                        if (parsed?.error) throw new Error(parsed.error);
                        const choice = parsed?.choices?.[0];
                            if (choice?.finish_reason) finishReason = choice.finish_reason;
                            const content = choice?.delta?.content;
                        if (content) {
                            analysis += content;
                            
                        }
                    } catch (error) {
                            if (!(error instanceof SyntaxError)) throw error;
                        // Ignore non-JSON SSE control lines.
                    }
                }
            }

            if (!doneReceived) {
                throw new Error("የAI Stream [DONE] ምልክት አልደረሰም፤ ሪፖርቱ አልታየም።");
            }

            if (finishReason === "length") {
                throw new Error("ሪፖርቱ በAI Token limit ምክንያት ተቋርጧል።");
            }
            if (finishReason !== "stop") {
                throw new Error("የAI ምላሽ መጨረሻ አልተረጋገጠም፤ ሪፖርቱ ሙሉ መሆኑ አልተረጋገጠም።");
            }
            if (!analysis.trim()) {
                throw new Error("AI ምንም የሚጠቅም ትንታኔ አልመለሰም።");
            }

            console.info("Management AI response diagnostic:", {
                responseLength: analysis.trim().length,
                isPublishedOnly: analysis.trim() === "Published"
            });

            renderAnalysis(analysis, reportTimestamp);

            statusBox.textContent = "✅ Management AI v2 ትንታኔ ተጠናቋል";
        } catch (error) {
            statusBox.textContent = "❌ ትንታኔው አልተሳካም";
            const errorMessage =
                error.name === "TimeoutError" || error.name === "AbortError"
                    ? "የጥያቄው ጊዜ ገደብ አልፏል። እባክዎ Evidence ወይም AI ሪፖርቱን እንደገና ይሞክሩ።"
                    : (error.message || "ያልታወቀ ስህተት።");

            const errorBox = document.createElement("p");
            errorBox.className = "management-ai-error";
            errorBox.textContent = "⚠️ " + errorMessage;
            resultBox.appendChild(errorBox);
        } finally {
            refreshButton.disabled = false;
        }
    }

    refreshButton.addEventListener("click", runAnalysis);
})();
