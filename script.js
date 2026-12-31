const video = document.getElementById("video");
const canvas = document.getElementById("canvas");
const ctx = canvas.getContext("2d");

const statusText = document.getElementById("status");
const directionText = document.getElementById("direction");
const startBtn = document.getElementById("startBtn");
const connectBtn = document.getElementById("connectBtn");

// Camera switch button
const switchBtn = document.createElement("button");
switchBtn.innerText = "SWITCH CAMERA";
switchBtn.style.margin = "10px";
switchBtn.style.padding = "12px";
switchBtn.style.display = "none";
startBtn.insertAdjacentElement("afterend", switchBtn);

// Customer buttons
const activateBtn = document.createElement("button");
activateBtn.innerText = "ACTIVATE CUSTOMER";
activateBtn.style.margin = "10px";
activateBtn.style.padding = "12px";
startBtn.parentNode.appendChild(activateBtn);

const releaseBtn = document.createElement("button");
releaseBtn.innerText = "RELEASE CUSTOMER";
releaseBtn.style.margin = "10px";
releaseBtn.style.padding = "12px";
startBtn.parentNode.appendChild(releaseBtn);

// Bluetooth
let bluetoothDevice = null;
let bluetoothCharacteristic = null;

async function sendCommand(command) {
    if (!bluetoothCharacteristic) return;

    try {
        const data = new TextEncoder().encode(command);
        await bluetoothCharacteristic.writeValue(data);
        console.log("Sent:", command);
    } catch (error) {
        console.error("Bluetooth Send Error:", error);
    }
}

// Voice announcement
function speak(message) {
    if (!("speechSynthesis" in window)) {
        console.log("Voice not supported");
        return;
    }

    window.speechSynthesis.cancel();

    const speech = new SpeechSynthesisUtterance(message);
    speech.lang = "en-US";
    speech.rate = 0.9;

    window.speechSynthesis.speak(speech);
}

// AI variables
let model = null;
let cameraStream = null;
let cameraRunning = false;
let detecting = false;
let cameraFacing = "user";

let positionHistory = [];
let previousDirection = "STOP";
let stableCount = 0;
let missedFrames = 0;

let smoothBox = null;
let smoothScore = null;

const CONFIDENCE = 0.50;
const LEFT_LIMIT = 0.40;
const RIGHT_LIMIT = 0.60;
const HISTORY_SIZE = 3;
const SMOOTHING = 0.55;

// Customer tracking
let selectionMode = false;
let currentPeople = [];

let targetBox = null;
let targetLocked = false;
let targetLost = false;
let targetMissedFrames = 0;

const TARGET_MISS_LIMIT = 3;
const TARGET_MATCH_DISTANCE = 0.18;

// Direction commands
let lastSentCommand = "";

function updateDirection(direction) {
    directionText.innerText = "DIRECTION: " + direction;

    if (direction !== lastSentCommand) {
        lastSentCommand = direction;
        sendCommand(direction);
    }
}

function resetTracking() {
    positionHistory = [];
    previousDirection = "STOP";
    stableCount = 0;
    missedFrames = 0;
    smoothBox = null;
    smoothScore = null;

    updateDirection("STOP");
}

// Load AI model
async function loadModel() {
    try {
        statusText.innerText = "Loading AI Model...";
        startBtn.disabled = true;

        model = await cocoSsd.load({
            base: "lite_mobilenet_v2"
        });

        statusText.innerText = "AI Model Ready!";
        startBtn.disabled = false;

    } catch (error) {
        statusText.innerText = "AI Model Loading Failed!";
        console.error(error);
    }
}

// Camera
async function openCamera() {
    cameraStream = await navigator.mediaDevices.getUserMedia({
        video: {
            facingMode: { ideal: cameraFacing }
        },
        audio: false
    });

    video.srcObject = cameraStream;
    await video.play();

    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;

    resetTracking();
}

async function startCamera() {
    if (!model || cameraRunning) return;

    try {
        startBtn.disabled = true;
        statusText.innerText = "Starting Camera...";

        await openCamera();

        cameraRunning = true;

        startBtn.innerText = "STOP CAMERA";
        startBtn.disabled = false;
        switchBtn.style.display = "inline-block";

        statusText.innerText = "Camera Started";

        detectPerson();

    } catch (error) {
        console.error(error);
        statusText.innerText = "Camera Access Failed!";

        startBtn.innerText = "START CAMERA";
        startBtn.disabled = false;
    }
}

// Switch camera
async function switchCamera() {
    if (!cameraRunning) return;

    try {
        switchBtn.disabled = true;
        cameraRunning = false;

        if (cameraStream) {
            cameraStream.getTracks().forEach(track => track.stop());
            cameraStream = null;
        }

        video.srcObject = null;

        while (detecting) {
            await new Promise(resolve => setTimeout(resolve, 50));
        }

        cameraFacing =
            cameraFacing === "user" ? "environment" : "user";

        await openCamera();

        cameraRunning = true;

        statusText.innerText =
            cameraFacing === "user"
                ? "Front Camera Active"
                : "Back Camera Active";

        switchBtn.disabled = false;
        detectPerson();

    } catch (error) {
        console.error(error);
        statusText.innerText = "Camera Switch Failed!";
        switchBtn.disabled = false;
    }
}

// Stop camera
function stopCamera() {
    cameraRunning = false;

    if (cameraStream) {
        cameraStream.getTracks().forEach(track => track.stop());
        cameraStream = null;
    }

    video.srcObject = null;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    selectionMode = false;
    targetBox = null;
    targetLocked = false;
    targetLost = false;
    currentPeople = [];

    resetTracking();

    statusText.innerText = "Camera Stopped";
    startBtn.innerText = "START CAMERA";
    startBtn.disabled = false;
    switchBtn.style.display = "none";
}

startBtn.addEventListener("click", () => {
    if (cameraRunning) {
        stopCamera();
    } else {
        startCamera();
    }
});

switchBtn.addEventListener("click", switchCamera);

// Direction calculation
function calculateDirection(centerX) {
    const position = centerX / canvas.width;

    if (position < LEFT_LIMIT) return "LEFT";
    if (position > RIGHT_LIMIT) return "RIGHT";

    return "CENTER";
}

function getStableDirection(newDirection) {
    if (newDirection === previousDirection) {
        stableCount++;
    } else {
        previousDirection = newDirection;
        stableCount = 1;
    }

    if (stableCount >= 2) {
        return newDirection;
    }

    return directionText.innerText.replace("DIRECTION: ", "");
}

// Smooth bounding box
function smoothDetection(person) {
    const [x, y, width, height] = person.bbox;

    if (smoothBox === null) {
        smoothBox = [x, y, width, height];
        smoothScore = person.score;
    } else {
        smoothBox = smoothBox.map((oldValue, index) =>
            oldValue + SMOOTHING * (
                person.bbox[index] - oldValue
            )
        );

        smoothScore += SMOOTHING * (
            person.score - smoothScore
        );
    }

    return {
        bbox: smoothBox,
        score: smoothScore
    };
}

// Draw person box
function drawPerson(person, color, label) {
    const [x, y, width, height] = person.bbox;

    ctx.strokeStyle = color;
    ctx.lineWidth = 4;
    ctx.strokeRect(x, y, width, height);

    ctx.fillStyle = color;
    ctx.font = "20px Arial";
    ctx.fillText(label, x, y > 25 ? y - 5 : 25);
}

// Activate customer
activateBtn.addEventListener("click", () => {
    if (!cameraRunning) {
        alert("Please start the camera first!");
        return;
    }

    targetBox = null;
    targetLocked = false;
    targetLost = false;
    targetMissedFrames = 0;

    smoothBox = null;
    positionHistory = [];

    selectionMode = true;

    resetTracking();

    statusText.innerText = "TAP THE CUSTOMER TO SELECT";

    speak("Please select your customer.");
});

// Select customer by touching their box
canvas.style.pointerEvents = "auto";
canvas.style.cursor = "crosshair";

canvas.addEventListener("click", (event) => {
    if (!selectionMode || currentPeople.length === 0) return;

    const rect = canvas.getBoundingClientRect();

    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;

    const clickX = (event.clientX - rect.left) * scaleX;
    const clickY = (event.clientY - rect.top) * scaleY;

    const selectedPerson = currentPeople.find(person => {
        const [x, y, width, height] = person.bbox;

        return (
            clickX >= x &&
            clickX <= x + width &&
            clickY >= y &&
            clickY <= y + height
        );
    });

    if (!selectedPerson) {
        statusText.innerText = "PLEASE TAP INSIDE A PERSON BOX";
        return;
    }

    targetBox = [...selectedPerson.bbox];

    targetLocked = true;
    targetLost = false;
    targetMissedFrames = 0;
    selectionMode = false;

    smoothBox = null;
    positionHistory = [];

    resetTracking();

    statusText.innerText = "CUSTOMER ACTIVATED";

    speak("Customer activated. Smart trolley is ready to follow you.");
});

// Release customer
releaseBtn.addEventListener("click", () => {
    selectionMode = false;

    targetBox = null;
    targetLocked = false;
    targetLost = false;
    targetMissedFrames = 0;

    smoothBox = null;
    positionHistory = [];

    resetTracking();

    statusText.innerText = "CUSTOMER RELEASED";

    speak("Customer released. Thank you.");
});

// Find the same target using its previous position
function findTarget(people) {
    if (!targetBox || people.length === 0) return null;

    const oldCenterX = targetBox[0] + targetBox[2] / 2;
    const oldCenterY = targetBox[1] + targetBox[3] / 2;

    let bestPerson = null;
    let bestDistance = Infinity;

    for (const person of people) {
        const [x, y, width, height] = person.bbox;

        const centerX = x + width / 2;
        const centerY = y + height / 2;

        const dx = (centerX - oldCenterX) / canvas.width;
        const dy = (centerY - oldCenterY) / canvas.height;

        const distance = Math.sqrt(dx * dx + dy * dy);

        const oldArea = targetBox[2] * targetBox[3];
        const newArea = width * height;
        const areaRatio = newArea / Math.max(oldArea, 1);

        if (
            distance < TARGET_MATCH_DISTANCE &&
            areaRatio > 0.4 &&
            areaRatio < 2.5 &&
            distance < bestDistance
        ) {
            bestDistance = distance;
            bestPerson = person;
        }
    }

    return bestPerson;
}

// Human detection
async function detectPerson() {
    if (!cameraRunning || detecting) return;

    detecting = true;

    try {
        if (video.readyState >= 2) {
            const predictions = await model.detect(video);

            if (!cameraRunning) {
                detecting = false;
                return;
            }

            ctx.clearRect(0, 0, canvas.width, canvas.height);

            const people = predictions.filter(person =>
                person.class === "person" &&
                person.score >= CONFIDENCE
            );

            currentPeople = people;

            // Selection mode: show all people
            if (selectionMode) {
                people.forEach((person, index) => {
                    drawPerson(
                        person,
                        "#ffff00",
                        "CUSTOMER " + (index + 1) + " - TAP"
                    );
                });

                statusText.innerText =
                    people.length > 0
                        ? "TAP THE CUSTOMER YOU WANT"
                        : "SEARCHING CUSTOMERS";

                updateDirection("STOP");
            }

            // Customer locked
            else if (targetLocked && !targetLost) {
                const person = findTarget(people);

                if (person) {
                    targetMissedFrames = 0;

                    targetBox = [...person.bbox];

                    const smoothPerson = smoothDetection(person);

                    const [x, y, width, height] =
                        smoothPerson.bbox;

                    drawPerson(
                        { bbox: [x, y, width, height] },
                        "#00ffad",
                        "LOCKED CUSTOMER"
                    );

                    const centerX = x + width / 2;

                    positionHistory.push(centerX);

                    if (positionHistory.length > HISTORY_SIZE) {
                        positionHistory.shift();
                    }

                    const averageX =
                        positionHistory.reduce(
                            (sum, value) => sum + value, 0
                        ) / positionHistory.length;

                    const newDirection =
                        calculateDirection(averageX);

                    const finalDirection =
                        getStableDirection(newDirection);

                    updateDirection(finalDirection);

                    statusText.innerText = "CUSTOMER ACTIVATED - FOLLOWING";
                } else {
                    targetMissedFrames++;

                    if (targetMissedFrames >= TARGET_MISS_LIMIT) {
                        targetLost = true;

                        updateDirection("STOP");

                        statusText.innerText =
                            "CUSTOMER LOST - TROLLEY STOPPED";
                    } else {
                        updateDirection("STOP");
                        statusText.innerText = "SEARCHING LOCKED CUSTOMER";
                    }
                }
            }

            // No customer selected
            else {
                updateDirection("STOP");

                if (targetLost) {
                    statusText.innerText =
                        "CUSTOMER LOST - ACTIVATE AGAIN";
                } else {
                    statusText.innerText =
                        "NO CUSTOMER ACTIVATED";
                }
            }
        }

    } catch (error) {
        console.error(error);
        updateDirection("STOP");
        statusText.innerText = "DETECTION ERROR!";
    }

    detecting = false;

    if (cameraRunning) {
        setTimeout(detectPerson, 100);
    }
}

// Load model
loadModel();

// Connect ESP32 using Bluetooth
connectBtn.addEventListener("click", async () => {
    try {
        connectBtn.innerText = "Connecting...";

        bluetoothDevice = await navigator.bluetooth.requestDevice({
            filters: [{ name: "SMART_CART" }],
            optionalServices: [
                "6e400001-b5a3-f393-e0a9-e50e24dcca9e"
            ]
        });

        const server = await bluetoothDevice.gatt.connect();

        const service = await server.getPrimaryService(
            "6e400001-b5a3-f393-e0a9-e50e24dcca9e"
        );

        bluetoothCharacteristic = await service.getCharacteristic(
            "6e400002-b5a3-f393-e0a9-e50e24dcca9e"
        );

        connectBtn.innerText = "ESP32 CONNECTED";

        alert("ESP32 Bluetooth Connected!");

    } catch (error) {
        console.error(error);

        connectBtn.innerText = "CONNECT ESP32";

        alert("Bluetooth Connection Failed: " + error.message);
    }
});
