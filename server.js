// server.js - Versión corregida
require("dotenv").config();
const express = require("express");
const mongoose = require("mongoose");
const http = require("http");
const socketIo = require("socket.io");
const path = require("path");
const bcrypt = require("bcrypt");
const User = require("./models/User");
const Message = require("./models/Message");

const app = express();
const server = http.createServer(app);
const io = socketIo(server);

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, "public")));

// Conexión MongoDB
mongoose.connect(process.env.MONGO_URI || "mongodb://localhost:27017/chatdb")
  .then(() => console.log("✅ Conectado a MongoDB"))
  .catch(err => console.error("❌ Error conectando a MongoDB:", err));

// Rutas
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// Registrar usuario
app.post("/register", async (req, res) => {
  try {
    const { username, password } = req.body;
    const hashed = await bcrypt.hash(password, 10);
    const user = new User({ username, password: hashed });
    await user.save();
    res.status(201).send("Usuario registrado");
  } catch (err) {
    res.status(400).send("Error al registrar usuario");
  }
});

// Login usuario
app.post("/login", async (req, res) => {
  const { username, password } = req.body;
  const user = await User.findOne({ username });
  if (!user) return res.status(400).send("Usuario no encontrado");

  const match = await bcrypt.compare(password, user.password);
  if (!match) return res.status(400).send("Contraseña incorrecta");

  res.send("Login exitoso");
});

// Listar todos los usuarios (menos uno mismo)
app.get("/users/:username", async (req, res) => {
  const users = await User.find({ username: { $ne: req.params.username } }).select("username -_id");
  res.json(users);
});

// Obtener mensajes entre 2 usuarios (excluyendo eliminados)
app.get("/messages/:user1/:user2", async (req, res) => {
  try {
    const { user1, user2 } = req.params;
    console.log(`📨 Cargando mensajes entre ${user1} y ${user2}`);
    
    const messages = await Message.find({
      $or: [
        { sender: user1, receiver: user2 },
        { sender: user2, receiver: user1 }
      ],
      isDeleted: false
    }).sort({ timestamp: 1 });
    
    console.log(`✅ Encontrados ${messages.length} mensajes`);
    res.json(messages);
  } catch (error) {
    console.error("❌ Error cargando mensajes:", error);
    res.status(500).json({ error: "Error al cargar mensajes" });
  }
});

// Eliminar mensaje
app.delete("/messages/:messageId", async (req, res) => {
  try {
    const { messageId } = req.params;
    console.log(`🗑️ Intentando eliminar mensaje: ${messageId}`);
    
    const message = await Message.findById(messageId);
    
    if (!message) {
      console.log("❌ Mensaje no encontrado");
      return res.status(404).send("Mensaje no encontrado");
    }
    
    // Marcar como eliminado en lugar de borrar físicamente
    message.isDeleted = true;
    await message.save();
    
    console.log("✅ Mensaje marcado como eliminado");
    res.send("Mensaje eliminado");
  } catch (err) {
    console.error("❌ Error al eliminar mensaje:", err);
    res.status(500).send("Error al eliminar mensaje");
  }
});

// Socket.IO para chat en tiempo real
io.on("connection", (socket) => {
  console.log("🟢 Nuevo cliente conectado:", socket.id);

  socket.on("join", (username) => {
    socket.username = username;
    console.log(`👤 ${username} se unió al chat`);
  });

  socket.on("privateMessage", async ({ sender, receiver, text, isImage = false }) => {
    try {
      console.log(`📤 Mensaje de ${sender} para ${receiver}`);
      
      const msg = new Message({ 
        sender, 
        receiver, 
        text, 
        isImage,
        timestamp: new Date()
      });
      
      await msg.save();
      
      const messageData = { 
        _id: msg._id.toString(),
        sender, 
        text, 
        isImage,
        timestamp: msg.timestamp 
      };

      console.log(`✅ Mensaje guardado con ID: ${msg._id}`);

      // Enviar al receptor
      io.sockets.sockets.forEach((s) => {
        if (s.username === receiver) {
          console.log(`📨 Enviando a receptor ${receiver}`);
          s.emit("privateMessage", messageData);
        }
      });

      // Enviar confirmación al emisor
      console.log(`📨 Confirmación a emisor ${sender}`);
      socket.emit("privateMessage", messageData);
      
    } catch (error) {
      console.error("❌ Error enviando mensaje:", error);
      socket.emit("messageError", { error: "Error al enviar mensaje" });
    }
  });

  socket.on("deleteMessage", async ({ messageId, sender, receiver }) => {
    try {
      console.log(`🗑️ Solicitud de eliminación: ${messageId} por ${sender}`);
      
      const message = await Message.findById(messageId);
      
      if (!message) {
        console.log("❌ Mensaje no encontrado para eliminar");
        socket.emit("deleteMessageError", { 
          messageId, 
          error: "Mensaje no encontrado" 
        });
        return;
      }
      
      // Solo el remitente puede eliminar el mensaje
      if (message.sender !== sender) {
        console.log("❌ Permiso denegado para eliminar mensaje");
        socket.emit("deleteMessageError", { 
          messageId, 
          error: "No tienes permiso para eliminar este mensaje" 
        });
        return;
      }
      
      message.isDeleted = true;
      await message.save();
      
      console.log("✅ Mensaje eliminado correctamente");
      
      // Notificar a ambos usuarios
      io.sockets.sockets.forEach((s) => {
        if (s.username === sender || s.username === receiver) {
          console.log(`📢 Notificando eliminación a: ${s.username}`);
          s.emit("messageDeleted", { messageId });
        }
      });
      
    } catch (err) {
      console.error("❌ Error eliminando mensaje:", err);
      socket.emit("deleteMessageError", { 
        messageId, 
        error: "Error al eliminar mensaje" 
      });
    }
  });

  socket.on("disconnect", () => {
    console.log("🔴 Cliente desconectado:", socket.id);
  });
});

// Iniciar servidor
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`🚀 Servidor en http://localhost:${PORT}`));