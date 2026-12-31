const video = document.getElementById("video");
const canvas = document.getElementById("canvas");
const ctx = canvas.getContext("2d");

const statusText = document.getElementById("status");
const directionText = document.getElementById("direction");
const startBtn = document.getElementById("startBtn");
const connectBtn = document.getElementById("connectBtn");

// Create Camera Switch Button
const switchBtn = document.createElement("button");
switchBtn.innerText = "SWITCH CAMERA";
switchBtn.style.margin = "10px";
switchBtn.style.padding = "12px";
switchBtn.style.display = "none";
startBtn.insertAdjacentElement("afterend", switchBtn);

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

let model = null;
let cameraStream = null;
let cameraRunning = false;
let detecting = false;

let cameraFacing = "user";

let positionHistory = [];
let previousDirection = "STOP";
let stableCount = 0;
let missedFrames = 0;

// Smooth tracking variables
let smoothBox = null;
let smoothScore = null;

// Settings
const CONFIDENCE = 0.50;
const LEFT_LIMIT = 0.40;
const RIGHT_LIMIT = 0.60;
const HISTORY_SIZE = 3;
const SMOOTHING = 0.55;

// Update direction
// Update direction and send Bluetooth command
let lastSentCommand = "";

function updateDirection(direction) {
    directionText.innerText = "DIRECTION: " + direction;

    if (direction !== lastSentCommand) {
        lastSentCommand = direction;
        sendCommand(direction);
    }
}
// Reset tracking
function resetTracking() {
    positionHistory = [];
    previousDirection = "STOP";
    stableCount = 0;
    missedFrames = 0;
    smoothBox = null;
    smoothScore = null;

    updateDirection("STOP");
}

// Load AI Model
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

// Open Camera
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

// Start Camera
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

        switchBtn.style.display = "none";
    }
}

// Switch Front / Back Camera
async function switchCamera() {

    if (!cameraRunning) return;

    try {
        switchBtn.disabled = true;
        statusText.innerText = "Switching Camera...";

        // Temporarily stop detection
        cameraRunning = false;

        // Stop current camera
        if (cameraStream) {
            cameraStream.getTracks().forEach(track => track.stop());
            cameraStream = null;
        }

        video.srcObject = null;

        // Wait for previous detection to finish
        while (detecting) {
            await new Promise(resolve => setTimeout(resolve, 50));
        }

        // Change camera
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

// Stop Camera
function stopCamera() {

    cameraRunning = false;

    if (cameraStream) {
        cameraStream.getTracks().forEach(track => track.stop());
        cameraStream = null;
    }

    video.srcObject = null;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    resetTracking();

    statusText.innerText = "Camera Stopped";

    startBtn.innerText = "START CAMERA";
    startBtn.disabled = false;

    switchBtn.style.display = "none";
}

// Start / Stop Button
startBtn.addEventListener("click", () => {

    if (cameraRunning) {
        stopCamera();
    } else {
        startCamera();
    }

});

// Switch Button
switchBtn.addEventListener("click", switchCamera);

// Calculate Direction
function calculateDirection(centerX) {

    const position = centerX / canvas.width;

    if (position < LEFT_LIMIT) return "LEFT";
    if (position > RIGHT_LIMIT) return "RIGHT";

    return "CENTER";
}

// Stable Direction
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

// Smooth Bounding Box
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

// Human Detection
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

            if (people.length > 0) {

                missedFrames = 0;

                // Select largest detected person
                const person = people.reduce((largest, current) => {

                    const largestArea =
                        largest.bbox[2] * largest.bbox[3];

                    const currentArea =
                        current.bbox[2] * current.bbox[3];

                    return currentArea > largestArea
                        ? current
                        : largest;

                });

                // Apply smoothing
                const smoothPerson = smoothDetection(person);

                const [x, y, width, height] =
                    smoothPerson.bbox;

                // Draw green box
                ctx.strokeStyle = "#00ffad";
                ctx.lineWidth = 4;
                ctx.strokeRect(x, y, width, height);

                // Display percentage
                ctx.fillStyle = "#00ffad";
                ctx.font = "20px Arial";

                ctx.fillText(
                    "PERSON " +
                    Math.round(smoothPerson.score * 100) + "%",
                    x,
                    y > 25 ? y - 5 : 25
                );

                // Calculate center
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

                statusText.innerText =
                    "HUMAN DETECTED: " + people.length;

            } else {

                missedFrames++;

                if (missedFrames >= 3) {

                    resetTracking();
                    statusText.innerText = "NO HUMAN DETECTED";

                } else {

                    statusText.innerText = "Searching Human...";

                }
            }
        }

    } catch (error) {

        console.error(error);
        statusText.innerText = "Detection Error!";

    }

    detecting = false;

    if (cameraRunning) {
        setTimeout(detectPerson, 100);
    }
}

// Load AI Model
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
