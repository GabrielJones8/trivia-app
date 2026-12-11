(() => {
    const API_URL = "https://opentdb.com/api.php";
    const STATS_KEY = "trivia-quest.stats.v1";
    const ACTIVE_GAME_KEY = "trivia-quest.active-game.v1";
    const QUESTION_COUNTS = [5, 10, 15, 20];
    const QUESTION_COUNTS_DESCENDING = [...QUESTION_COUNTS].reverse();
    const API_REQUEST_INTERVAL_MS = 5000;
    const API_ERRORS = {
        1: "There aren't enough questions available right now.",
        2: "The trivia request was not accepted.",
        3: "The trivia service could not find a session.",
        4: "The trivia session has run out of questions.",
        5: "The trivia service is busy. Wait a few seconds and try again."
    };
    const categoryAvailability = new Map();
    let availabilityRequestId = 0;
    let triviaRequestQueue = Promise.resolve();
    let lastTriviaRequestAt = 0;

    function requestTrivia(query, isCurrent) {
        const request = triviaRequestQueue.then(async () => {
            const waitTime = Math.max(
                0,
                API_REQUEST_INTERVAL_MS - (Date.now() - lastTriviaRequestAt)
            );
            if (waitTime > 0) {
                await new Promise((resolve) => window.setTimeout(resolve, waitTime));
            }
            if (isCurrent && !isCurrent()) {
                return null;
            }

            lastTriviaRequestAt = Date.now();
            return fetch(`${API_URL}?${query.toString()}`);
        });
        triviaRequestQueue = request.then(() => undefined, () => undefined);
        return request;
    }

    function getApiError(responseCode) {
        return API_ERRORS[responseCode] || "The trivia service returned an unexpected response.";
    }

    function decodeHtml(value) {
        const documentFromText = new DOMParser().parseFromString(value, "text/html");
        return documentFromText.body.textContent || "";
    }

    function createGameId() {
        if (window.crypto && typeof window.crypto.randomUUID === "function") {
            return window.crypto.randomUUID();
        }
        return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }

    function readStats() {
        const saved = window.localStorage.getItem(STATS_KEY);
        if (saved === null) {
            return [];
        }

        const games = JSON.parse(saved);
        if (!Array.isArray(games) || games.some((game) => (
            !game
            || typeof game.id !== "string"
            || !Number.isInteger(game.score)
            || !Number.isInteger(game.total)
            || game.total < 1
            || game.score < 0
            || game.score > game.total
            || typeof game.completedAt !== "string"
        ))) {
            throw new Error("Saved stats are invalid. Clear the browser's Trivia Quest history to start fresh.");
        }
        return games;
    }

    function showNotice(element, message, isError) {
        element.textContent = message;
        element.classList.toggle("notice-error", isError);
        element.hidden = false;
    }

    async function checkCategoryAvailability(categoryId) {
        const requestId = ++availabilityRequestId;
        const questionCount = document.getElementById("question-count");
        const startButton = document.getElementById("start-button");
        const message = document.getElementById("setup-message");
        const categorySelect = document.getElementById("category");
        const categoryName = categorySelect.options[categorySelect.selectedIndex].text;
        const isCurrent = () => requestId === availabilityRequestId;
        const cachedAvailability = categoryAvailability.get(categoryId);

        questionCount.disabled = true;
        startButton.disabled = true;
        showNotice(message, `Checking available question amounts for ${categoryName}…`, false);

        if (cachedAvailability) {
            applyCategoryAvailability(cachedAvailability, categoryName);
            return;
        }

        Array.from(questionCount.options).forEach((option) => {
            option.disabled = false;
            option.textContent = `${option.value} questions`;
        });

        const availableCounts = new Set();
        try {
            for (const amount of QUESTION_COUNTS_DESCENDING) {
                if (!isCurrent()) {
                    return;
                }

                showNotice(message, `Checking whether ${amount} questions are available for ${categoryName}…`, false);
                const query = new URLSearchParams({
                    amount: String(amount),
                    category: categoryId,
                    difficulty: "medium",
                    type: "boolean"
                });
                const response = await requestTrivia(query, isCurrent);
                if (!response) {
                    return;
                }
                if (!response.ok) {
                    throw new Error(`The trivia service returned HTTP ${response.status}.`);
                }

                const payload = await response.json();
                if (payload.response_code === 1) {
                    continue;
                }
                if (payload.response_code !== 0) {
                    throw new Error(getApiError(payload.response_code));
                }
                if (!Array.isArray(payload.results) || payload.results.length < amount) {
                    throw new Error("The trivia service returned an incomplete availability result.");
                }

                QUESTION_COUNTS
                    .filter((count) => count <= amount)
                    .forEach((count) => availableCounts.add(count));
                break;
            }

            if (!isCurrent()) {
                return;
            }
            categoryAvailability.set(categoryId, availableCounts);
            applyCategoryAvailability(availableCounts, categoryName);
        } catch (error) {
            if (!isCurrent()) {
                return;
            }
            questionCount.disabled = false;
            startButton.disabled = false;
            const reason = error instanceof Error ? error.message : "Please try again.";
            showNotice(
                message,
                `Couldn't check question availability. ${reason} You can still try starting the quiz.`,
                true
            );
        }
    }

    function applyCategoryAvailability(availableCounts, categoryName) {
        const questionCount = document.getElementById("question-count");
        const startButton = document.getElementById("start-button");
        const message = document.getElementById("setup-message");
        const options = Array.from(questionCount.options);

        options.forEach((option) => {
            const isAvailable = availableCounts.has(Number(option.value));
            option.disabled = !isAvailable;
            option.textContent = `${option.value} questions${isAvailable ? "" : " (unavailable)"}`;
        });

        const selectedOption = options[questionCount.selectedIndex];
        if (selectedOption && selectedOption.disabled && availableCounts.size > 0) {
            questionCount.value = String(Math.max(...availableCounts));
        }

        questionCount.disabled = false;
        startButton.disabled = availableCounts.size === 0;
        if (availableCounts.size === 0) {
            showNotice(message, `No matching questions are available for ${categoryName}. Choose another category.`, true);
            return;
        }

        const disabledCounts = QUESTION_COUNTS.filter((count) => !availableCounts.has(count));
        const unavailableMessage = disabledCounts.length > 0
            ? ` Unavailable amounts (${disabledCounts.join(", ")}) are disabled.`
            : "";
        showNotice(message, `Question availability checked for ${categoryName}.${unavailableMessage}`, false);
    }

    async function startGame(event) {
        event.preventDefault();

        const button = document.getElementById("start-button");
        const message = document.getElementById("setup-message");
        const category = document.getElementById("category");
        const questionCount = document.getElementById("question-count");
        const originalLabel = button.textContent.trim();
        button.disabled = true;
        button.textContent = "Loading questions…";
        message.hidden = true;
        message.classList.remove("notice-error");
        showNotice(message, "Connecting to Open Trivia Database…", false);

        try {
            const query = new URLSearchParams({
                amount: questionCount.value,
                category: category.value,
                difficulty: "medium",
                type: "boolean"
            });
            const response = await requestTrivia(query);
            if (!response.ok) {
                throw new Error(`The trivia service returned HTTP ${response.status}.`);
            }

            const payload = await response.json();
            if (payload.response_code !== 0) {
                throw new Error(getApiError(payload.response_code));
            }
            if (!Array.isArray(payload.results) || payload.results.length === 0) {
                throw new Error("The trivia service returned no questions.");
            }

            const questions = payload.results.map((item) => {
                if (typeof item.question !== "string" || !["True", "False"].includes(item.correct_answer)) {
                    throw new Error("The trivia service returned a question in an unsupported format.");
                }
                return {
                    question: decodeHtml(item.question),
                    correctAnswer: item.correct_answer,
                    category: decodeHtml(item.category || "General Knowledge"),
                    difficulty: item.difficulty || "medium"
                };
            });

            const game = {
                id: createGameId(),
                questions,
                currentIndex: 0,
                answers: [],
                startedAt: Date.now()
            };
            window.sessionStorage.setItem(ACTIVE_GAME_KEY, JSON.stringify(game));
            window.location.href = "trivia.html";
        } catch (error) {
            const reason = error instanceof Error ? error.message : "Please try again.";
            showNotice(message, `Couldn't start the quiz. ${reason}`, true);
            button.disabled = false;
            button.textContent = originalLabel;
        }
    }

    function readActiveGame() {
        const saved = window.sessionStorage.getItem(ACTIVE_GAME_KEY);
        if (saved === null) {
            return null;
        }

        const game = JSON.parse(saved);
        const valid = game
            && typeof game.id === "string"
            && Array.isArray(game.questions)
            && game.questions.length > 0
            && Array.isArray(game.answers)
            && Number.isInteger(game.currentIndex)
            && game.currentIndex >= 0
            && game.currentIndex < game.questions.length
            && game.answers.length <= game.currentIndex + 1
            && game.questions.every((question) => (
                question
                && typeof question.question === "string"
                && ["True", "False"].includes(question.correctAnswer)
            ));

        if (!valid) {
            throw new Error("The saved game could not be loaded. Start a new quiz.");
        }
        return game;
    }

    function initGame() {
        const loading = document.getElementById("quiz-loading");
        const errorPanel = document.getElementById("quiz-error");
        const errorMessage = document.getElementById("quiz-error-message");
        const content = document.getElementById("quiz-content");
        const buttons = Array.from(document.querySelectorAll(".answer-button"));
        const nextButton = document.getElementById("next-question");
        const feedback = document.getElementById("answer-feedback");
        const questionHeading = document.getElementById("question-text");
        let game;

        try {
            game = readActiveGame();
        } catch (error) {
            loading.hidden = true;
            errorMessage.textContent = error instanceof Error ? error.message : "Start a new quiz.";
            errorPanel.hidden = false;
            return;
        }

        if (!game) {
            window.location.replace("index.html");
            return;
        }

        function showGameError(error) {
            loading.hidden = true;
            content.hidden = true;
            errorMessage.textContent = error instanceof Error ? error.message : "Please start a new quiz.";
            errorPanel.hidden = false;
        }

        function persistGame(updatedGame) {
            window.sessionStorage.setItem(ACTIVE_GAME_KEY, JSON.stringify(updatedGame));
        }

        function renderQuestion(moveFocus) {
            const question = game.questions[game.currentIndex];
            const savedAnswer = game.answers[game.currentIndex];
            const answeredCount = game.answers.length;
            const percent = Math.round((answeredCount / game.questions.length) * 100);

            document.getElementById("question-count").textContent =
                `Question ${game.currentIndex + 1} of ${game.questions.length}`;
            document.getElementById("progress-percent").textContent = `${percent}%`;
            document.getElementById("question-progress").setAttribute("aria-valuemax", String(game.questions.length));
            document.getElementById("question-progress").setAttribute("aria-valuenow", String(answeredCount));
            document.getElementById("progress-fill").style.width = `${percent}%`;
            document.getElementById("current-score").textContent = String(
                game.answers.filter((answer) => answer && answer.isCorrect).length
            );
            document.getElementById("question-category").textContent = question.category;
            document.getElementById("question-difficulty").textContent = question.difficulty;
            questionHeading.textContent = question.question;
            feedback.hidden = !savedAnswer;
            nextButton.hidden = !savedAnswer;

            buttons.forEach((button) => {
                const answer = button.dataset.answer;
                button.disabled = Boolean(savedAnswer);
                button.classList.remove("is-correct", "is-incorrect");
                button.setAttribute("aria-pressed", String(Boolean(savedAnswer && savedAnswer.answer === answer)));

                if (savedAnswer && answer === question.correctAnswer) {
                    button.classList.add("is-correct");
                } else if (savedAnswer && savedAnswer.answer === answer) {
                    button.classList.add("is-incorrect");
                }
            });

            if (savedAnswer) {
                feedback.classList.toggle("correct", savedAnswer.isCorrect);
                feedback.classList.toggle("incorrect", !savedAnswer.isCorrect);
                feedback.textContent = savedAnswer.isCorrect
                    ? "That's right! Nice one."
                    : `Not quite. The correct answer is ${question.correctAnswer}.`;
                nextButton.textContent = game.currentIndex === game.questions.length - 1
                    ? "View your stats"
                    : "Next question →";
            }

            loading.hidden = true;
            errorPanel.hidden = true;
            content.hidden = false;
            if (moveFocus) {
                questionHeading.focus();
            }
        }

        function finishGame() {
            try {
                const games = readStats();
                if (!games.some((record) => record.id === game.id)) {
                    const score = game.answers.filter((answer) => answer && answer.isCorrect).length;
                    games.unshift({
                        id: game.id,
                        score,
                        total: game.questions.length,
                        completedAt: new Date().toISOString(),
                        durationSeconds: Math.max(0, Math.round((Date.now() - game.startedAt) / 1000))
                    });
                    window.localStorage.setItem(STATS_KEY, JSON.stringify(games));
                }
                window.location.href = "scoreboard.html";
            } catch (error) {
                feedback.classList.remove("correct");
                feedback.classList.add("incorrect");
                feedback.textContent = error instanceof Error
                    ? `Your score couldn't be saved: ${error.message}`
                    : "Your score couldn't be saved. Check your browser storage and try again.";
                feedback.hidden = false;
            }
        }

        buttons.forEach((button) => {
            button.addEventListener("click", () => {
                if (game.answers[game.currentIndex]) {
                    return;
                }

                const answer = button.dataset.answer;
                const question = game.questions[game.currentIndex];
                const updatedGame = {
                    ...game,
                    answers: [
                        ...game.answers,
                        {
                            answer,
                            isCorrect: answer === question.correctAnswer
                        }
                    ]
                };

                try {
                    persistGame(updatedGame);
                    game = updatedGame;
                    renderQuestion(false);
                } catch (error) {
                    showGameError(error);
                }
            });
        });

        nextButton.addEventListener("click", () => {
            if (!game.answers[game.currentIndex]) {
                return;
            }
            if (game.currentIndex === game.questions.length - 1) {
                finishGame();
                return;
            }

            const updatedGame = { ...game, currentIndex: game.currentIndex + 1 };
            try {
                persistGame(updatedGame);
                game = updatedGame;
                renderQuestion(true);
            } catch (error) {
                showGameError(error);
            }
        });

        renderQuestion(false);
    }

    function formatDate(value) {
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) {
            return "Date unavailable";
        }
        return new Intl.DateTimeFormat(undefined, {
            dateStyle: "medium",
            timeStyle: "short"
        }).format(date);
    }

    function initStats() {
        const dashboard = document.getElementById("stats-dashboard");
        const error = document.getElementById("stats-error");
        const history = document.getElementById("game-history");
        const emptyHistory = document.getElementById("empty-history");
        const clearButton = document.getElementById("clear-stats");

        function render() {
            let games;
            try {
                games = readStats();
            } catch (exception) {
                dashboard.hidden = true;
                showNotice(
                    error,
                    exception instanceof Error ? exception.message : "Stats could not be loaded.",
                    true
                );
                return;
            }

            error.hidden = true;
            dashboard.hidden = false;
            document.getElementById("games-played").textContent = String(games.length);
            emptyHistory.hidden = games.length > 0;
            clearButton.hidden = games.length === 0;
            history.replaceChildren();

            if (games.length === 0) {
                document.getElementById("best-score").textContent = "—";
                document.getElementById("average-accuracy").textContent = "—";
                return;
            }

            const best = games.reduce((currentBest, game) => (
                game.score / game.total > currentBest.score / currentBest.total ? game : currentBest
            ));
            const averageAccuracy = Math.round(
                games.reduce((total, game) => total + (game.score / game.total), 0) / games.length * 100
            );
            document.getElementById("best-score").textContent = `${best.score}/${best.total}`;
            document.getElementById("average-accuracy").textContent = `${averageAccuracy}%`;

            games.slice(0, 10).forEach((game, index) => {
                const item = document.createElement("li");
                const details = document.createElement("div");
                const title = document.createElement("strong");
                const time = document.createElement("time");
                const score = document.createElement("span");

                title.textContent = `Round ${games.length - index}`;
                time.dateTime = game.completedAt;
                time.textContent = formatDate(game.completedAt);
                score.className = "game-score";
                score.textContent = `${game.score} / ${game.total}`;

                details.append(title, time);
                item.append(details, score);
                history.append(item);
            });
        }

        clearButton.addEventListener("click", () => {
            if (!window.confirm("Clear all Trivia Quest stats saved in this browser?")) {
                return;
            }

            try {
                window.localStorage.removeItem(STATS_KEY);
                render();
            } catch (exception) {
                showNotice(
                    error,
                    exception instanceof Error ? exception.message : "Stats could not be cleared.",
                    true
                );
            }
        });

        render();
    }

    const page = document.body.dataset.page;
    if (page === "setup") {
        const categorySelect = document.getElementById("category");
        const selectedCategory = document.getElementById("selected-category");
        const questionCountSelect = document.getElementById("question-count");
        const selectedQuestionCount = document.getElementById("selected-question-count");
        const challengeHeading = document.getElementById("challenge-heading");
        categorySelect.addEventListener("change", () => {
            selectedCategory.textContent = categorySelect.options[categorySelect.selectedIndex].text;
            checkCategoryAvailability(categorySelect.value);
        });
        questionCountSelect.addEventListener("change", () => {
            selectedQuestionCount.textContent = questionCountSelect.value;
            challengeHeading.textContent = `One round. ${questionCountSelect.value} questions.`;
        });
        document.getElementById("setup-form").addEventListener("submit", startGame);
        checkCategoryAvailability(categorySelect.value);
    } else if (page === "game") {
        initGame();
    } else if (page === "stats") {
        initStats();
    }
})();
